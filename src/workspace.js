/**
 * Fetch a pull request's code into a local sandbox checkout and compute its diff.
 *
 * The code being fetched is untrusted, so this is deliberately defensive:
 *   - nothing from the repository is ever executed (no install, no build, no tests, no hooks)
 *   - symlinks are checked out as plain files, so a link to ~/.ssh cannot be followed
 *   - the token travels in an environment-provided header, never in a URL or argv
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 64 * 1024 * 1024;

export class WorkspaceError extends Error {}

function gitEnv(authHeader) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LFS_SKIP_SMUDGE: "1" };
  if (authHeader) {
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = "http.extraHeader";
    env.GIT_CONFIG_VALUE_0 = authHeader;
  }
  return env;
}

export async function prepareCheckout({ host, pull, workDir, maxDiffBytes }) {
  const repoDir = path.join(workDir, "repos", host.key.replace(/[^\w.-]+/g, "_"));
  const noHooksDir = path.join(workDir, "no-hooks");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(noHooksDir, { recursive: true });

  const source = host.gitSource(pull.number);
  const env = gitEnv(source.authHeader);
  // Never run hooks in the sandbox, and never ask a credential helper for anything.
  const base = ["-c", `core.hooksPath=${noHooksDir}`, "-c", "credential.helper=", "-c", "core.symlinks=false"];
  const git = async (args) => {
    try {
      const { stdout } = await execFileAsync("git", [...base, ...args], { cwd: repoDir, env, maxBuffer: MAX_BUFFER, windowsHide: true });
      return stdout;
    } catch (err) {
      const detail = String(err.stderr || err.message).trim().split("\n").slice(-2).join(" ");
      throw new WorkspaceError(`git ${args[0]} failed: ${detail.slice(0, 300)}`);
    }
  };

  if (!fs.existsSync(path.join(repoDir, ".git"))) await git(["init", "--quiet"]);

  await git([
    "fetch", "--quiet", "--no-tags", "--force", source.url,
    `+refs/heads/${pull.targetBranch}:refs/bakul/target`,
    `+${source.ref}:refs/bakul/head`,
  ]);

  const headSha = (await git(["rev-parse", "refs/bakul/head"])).trim();
  const baseSha = (await git(["merge-base", "refs/bakul/target", "refs/bakul/head"])).trim();

  await git(["checkout", "--quiet", "--force", "--detach", headSha]);
  await git(["clean", "-fdxq"]);

  const diffArgs = ["--no-color", "--no-ext-diff", "--no-textconv", baseSha, headSha];
  const fullDiff = await git(["diff", "--unified=5", ...diffArgs]);
  const files = await git(["diff", "--name-status", ...diffArgs]);
  const stat = (await git(["diff", "--shortstat", ...diffArgs])).trim();

  const diffTruncated = Buffer.byteLength(fullDiff) > maxDiffBytes;
  const diff = diffTruncated
    ? `${Buffer.from(fullDiff).subarray(0, maxDiffBytes).toString("utf8")}\n\n[diff truncated by bakul-reviewer: read the remaining changed files directly]\n`
    : fullDiff;

  return { dir: repoDir, headSha, baseSha, diff, diffTruncated, files, stat };
}
