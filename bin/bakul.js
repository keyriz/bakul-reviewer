#!/usr/bin/env node
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

import { ConfigError, loadConfig } from "../src/config.js";
import { createDemo } from "../src/demo.js";
import { EngineError, MIN_ENGINE_VERSION, parseVersion, runReview, versionAtLeast } from "../src/engine.js";
import { HostError } from "../src/hosts/http.js";
import { createHost, matchRepo, parsePullUrl } from "../src/hosts/index.js";
import { decide } from "../src/policy.js";
import { stripMarker } from "../src/protocol.js";
import { reviewComment } from "../src/render.js";
import { ReviewFormatError } from "../src/review.js";
import { RequestError, createReviewer } from "../src/reviewer.js";
import { ServerError, startServer } from "../src/server.js";
import { WorkspaceError, prepareCheckout } from "../src/workspace.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const execFileAsync = promisify(execFile);

const HELP = `bakul-reviewer: AI code review and merge gatekeeper for GitHub and GitLab.

Usage: bakul <command> [options]

For maintainers (the reviewer side)
  init                       Create bakul.config.json in the current folder
  doctor                     Check the config, tokens, git and Claude Code
  serve                      Watch the repositories, review and merge on request,
                             and serve the dashboard
        --watch-only         ...dashboard only: never review or merge
        --demo               ...with made-up data, no tokens or Claude needed
        --port <number>      ...on another port (default 4517)
  review <pull-request-url>  Review once and print the result. Posts nothing, merges nothing.

For requesters
  request <pull-request-url> [note]
                             Ask for a review by posting the review command.
                             (Commenting "/bakulreview" on the pull request does the same.)

For everyone
  status [--limit 10] [--json]   List recent review requests and where they stand

Common options
  --config <file>            Config file (default: ./bakul.config.json, then ~/.bakul/config.json)

Docs: https://github.com/keyriz/bakul-reviewer#readme
`;

const STATUS_LABEL = {
  queued: "QUEUED",
  reviewing: "REVIEWING",
  merging: "MERGING",
  awaiting_approval: "NEEDS APPROVAL",
  merged: "MERGED",
  blocked: "CHANGES REQUESTED",
  failed: "FAILED",
  denied: "DENIED",
  superseded: "SUPERSEDED",
};

const COMMON = { config: { type: "string" } };

function setup(values, { requireTokens = true } = {}) {
  const { file, config } = loadConfig(values.config);
  if (requireTokens) {
    const missing = config.repos.filter((repo) => !repo.token);
    if (missing.length > 0) {
      const names = [...new Set(missing.map((repo) => repo.tokenEnv))].join(", ");
      throw new ConfigError(`Missing token: set ${names} in the environment or in a .env file next to ${path.basename(file)}.`);
    }
  }
  return { file, config, hosts: config.repos.map((repo) => createHost(repo)) };
}

function hostFor(url, config, hosts) {
  const parsed = parsePullUrl(url);
  if (!parsed) throw new RequestError("That is not a pull request or merge request URL.");
  const repo = matchRepo(parsed, config.repos);
  if (!repo) throw new RequestError(`${parsed.repo} is not one of the repositories in the config.`);
  return { parsed, host: hosts.find((h) => h.key === `${repo.host}:${repo.repo}`) };
}

async function cmdInit() {
  const target = path.join(process.cwd(), "bakul.config.json");
  if (fs.existsSync(target)) throw new ConfigError(`${target} already exists.`);
  fs.copyFileSync(path.join(ROOT, "bakul.config.example.json"), target);
  console.log(`Created ${target}`);
  console.log("Next: edit the repositories in it, set GITHUB_TOKEN and/or GITLAB_TOKEN, then run: bakul doctor");
  return 0;
}

async function cmdDoctor(argv) {
  const { values } = parseArgs({ args: argv, options: COMMON });
  let failures = 0;
  const check = (ok, label, detail = "") => {
    if (!ok) failures += 1;
    console.log(`${ok ? "ok  " : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
  };
  const version = async (command, args) => {
    try {
      return (await execFileAsync(command, args, { windowsHide: true })).stdout.trim().split("\n")[0];
    } catch {
      return null;
    }
  };

  const major = Number(process.versions.node.split(".")[0]);
  check(major >= 20, "Node.js 20.12 or newer", process.versions.node);
  const git = await version("git", ["--version"]);
  check(Boolean(git), "git is installed", git ?? "not found on PATH");

  let loaded = null;
  try {
    loaded = loadConfig(values.config);
    check(true, "Config is valid", loaded.file);
  } catch (err) {
    check(false, "Config is valid", err.message);
  }
  if (!loaded) return 1;

  const claude = await version(loaded.config.engine.command, ["--version"]);
  check(Boolean(claude), "Claude Code is installed", claude ?? `"${loaded.config.engine.command}" not found; see "engine.command"`);
  if (claude) {
    const found = parseVersion(claude);
    const recent = Boolean(found) && versionAtLeast(found, parseVersion(MIN_ENGINE_VERSION));
    check(recent, `Claude Code is ${MIN_ENGINE_VERSION} or newer`, recent ? "" : "older versions cannot sandbox a review; update Claude Code");
  }

  for (const repo of loaded.config.repos) {
    const label = `${repo.host}:${repo.repo}`;
    if (!repo.token) {
      check(false, label, `${repo.tokenEnv} is not set`);
      continue;
    }
    try {
      const host = createHost(repo);
      const login = await host.whoami();
      await host.listPulls(Date.now() - 86_400_000);
      check(true, label, `reachable as @${login}`);
    } catch (err) {
      check(false, label, err.message);
    }
  }

  console.log(failures === 0 ? "\nEverything looks good. Start with: bakul serve" : `\n${failures} check(s) failed.`);
  return failures === 0 ? 0 : 1;
}

async function cmdServe(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { ...COMMON, demo: { type: "boolean", default: false }, "watch-only": { type: "boolean", default: false }, port: { type: "string" } },
  });

  let config, hosts, reviewer;
  const reviewing = !values["watch-only"];
  if (values.demo) {
    ({ config, hosts, reviewer } = createDemo());
  } else {
    ({ config, hosts } = setup(values));
    reviewer = createReviewer({ config, hosts, actOnRequests: reviewing });
  }

  const port = values.port ? Number(values.port) : config.port;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new ConfigError("--port must be between 1024 and 65535.");

  const server = await startServer({ reviewer, config, hosts, port, demo: values.demo, reviewing });
  reviewer.start();

  console.log(`bakul-reviewer${values.demo ? " (DEMO: made-up data)" : ""}`);
  console.log(`  Dashboard: ${server.url}`);
  console.log(`  Watching:  ${hosts.map((host) => host.key).join(", ")}`);
  console.log(`  Mode:      ${reviewing ? `review and merge on "${config.commands.review}"` : "watch only (no reviews, no merges)"}`);
  console.log("Press Ctrl+C to stop.");

  const shutdown = async () => {
    reviewer.stop();
    await server.stop();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  return null; // keep running
}

async function cmdRequest(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: COMMON });
  if (positionals.length < 1) throw new RequestError("Usage: bakul request <pull-request-url> [note]");
  const [url, ...note] = positionals;
  const { config, hosts } = setup(values);
  const { parsed, host } = hostFor(url, config, hosts);
  const body = note.length > 0 ? `${config.commands.review} ${note.join(" ")}` : config.commands.review;
  const comment = await host.postComment(parsed.number, body);
  console.log(`Review requested on ${parsed.repo} ${host.kind === "gitlab" ? "!" : "#"}${parsed.number}`);
  console.log(`  ${comment.url}`);
  return 0;
}

async function cmdStatus(argv) {
  const { values } = parseArgs({ args: argv, options: { ...COMMON, limit: { type: "string", default: "10" }, json: { type: "boolean", default: false } } });
  const { config, hosts } = setup(values);
  const reviewer = createReviewer({ config, hosts, actOnRequests: false, log: { info() {}, error() {} } });
  await reviewer.refresh();
  const state = reviewer.getState();
  const runs = state.runs.slice(0, Math.max(1, Number(values.limit) || 10));

  if (values.json) {
    console.log(JSON.stringify({ errors: state.errors, runs }, null, 2));
  } else {
    for (const error of state.errors) console.log(`! ${error.repo}: ${error.message}`);
    if (runs.length === 0) console.log(`No review requests in the last ${config.historyDays} days.`);
    for (const run of runs) {
      console.log(`${STATUS_LABEL[run.status].padEnd(18)} ${run.repo} ${run.ref} -> ${run.targetBranch}   by @${run.requester}, ${new Date(run.requestedAt).toLocaleString()}`);
      console.log(`   ${run.title}`);
      if (run.summary) console.log(`   ${run.summary}`);
      console.log(`   ${run.url}\n`);
    }
  }
  return state.errors.length > 0 ? 1 : 0;
}

async function cmdReview(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: COMMON });
  if (positionals.length !== 1) throw new RequestError("Usage: bakul review <pull-request-url>");
  const { config, hosts } = setup(values);
  const { parsed, host } = hostFor(positionals[0], config, hosts);

  const pull = await host.getPull(parsed.number);
  console.error(`Fetching ${pull.repo} ${pull.ref} (${pull.sourceBranch} -> ${pull.targetBranch})...`);
  const checkout = await prepareCheckout({ host, pull, workDir: config.workDir, maxDiffBytes: config.engine.maxDiffBytes });
  if (!checkout.diff.trim()) throw new RequestError("There are no changes between the source and target branch.");

  console.error(`Reviewing ${checkout.headSha.slice(0, 7)} (${checkout.stat || "diff ready"}). This can take a few minutes...`);
  const run = { requester: "dry-run", note: "", requestId: "dry-run" };
  const { review, costUsd, durationMs } = await runReview({ config, pull, run, checkout });
  const outcome = decide({ review, targetBranch: pull.targetBranch, config });

  console.log(stripMarker(reviewComment({ requestId: run.requestId, requester: run.requester, pull, sha: checkout.headSha, review, outcome, commands: config.commands, costUsd, durationMs })));
  console.error("\nDry run: nothing was posted and nothing was merged.");
  return outcome.decision === "block" ? 2 : 0;
}

const COMMANDS = { init: cmdInit, doctor: cmdDoctor, serve: cmdServe, request: cmdRequest, status: cmdStatus, review: cmdReview };
const KNOWN_ERRORS = [ConfigError, RequestError, ServerError, HostError, EngineError, WorkspaceError, ReviewFormatError];

async function main() {
  const [name, ...argv] = process.argv.slice(2);
  if (!name || name === "help" || name === "--help" || name === "-h") {
    console.log(HELP);
    return 0;
  }
  if (name === "--version" || name === "-v" || name === "version") {
    console.log(JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version);
    return 0;
  }
  const command = COMMANDS[name];
  if (!command) throw new RequestError(`Unknown command "${name}". Run: bakul help`);
  return command(argv);
}

main().then(
  (code) => {
    if (code !== null) process.exit(code ?? 0);
  },
  (err) => {
    const known = KNOWN_ERRORS.some((type) => err instanceof type) || err?.code?.startsWith?.("ERR_PARSE_ARGS");
    console.error(known ? `Error: ${err.message}` : err);
    process.exit(1);
  },
);
