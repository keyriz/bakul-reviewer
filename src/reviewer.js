/**
 * The reviewer: watches the configured repositories, and for each request runs
 * checkout -> review -> decision -> merge -> deploy, reporting every step as a comment.
 *
 * All durable state lives in those comments. This process only keeps caches and a record of
 * what it already handled, so it can be stopped and restarted at any time.
 */

import { spawn } from "node:child_process";

import { EngineError, runReview } from "./engine.js";
import { HostError } from "./hosts/http.js";
import { matchRepo, parsePullUrl } from "./hosts/index.js";
import { decide, mayApprove, mayRequest } from "./policy.js";
import {
  deniedMessage,
  deployComment,
  mergeFailedMessage,
  mergedMessage,
  reviewComment,
  reviewFailedMessage,
  startedComment,
  statusComment,
} from "./render.js";
import { ReviewFormatError } from "./review.js";
import { buildRuns } from "./runs.js";
import { WorkspaceError, prepareCheckout } from "./workspace.js";

export class RequestError extends Error {}

const DAY_MS = 86_400_000;
const RECENT_MS = 10 * 60_000;
const DEPLOY_TIMEOUT_MS = 30 * 60_000;

/** Run the maintainer's deploy command. Its output goes to the reviewer's own terminal, never to a comment. */
export function runDeployCommand(command, extraEnv) {
  return new Promise((resolve) => {
    const child = spawn(command, { shell: true, stdio: "inherit", env: { ...process.env, ...extraEnv }, windowsHide: true });
    const timer = setTimeout(() => child.kill(), DEPLOY_TIMEOUT_MS);
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ ok: false, exitCode: -1 });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, exitCode: code ?? -1 });
    });
  });
}

/** A short reason that is safe to post publicly. Unknown errors are not echoed. */
function publicReason(err) {
  const known = [EngineError, WorkspaceError, ReviewFormatError, HostError].some((type) => err instanceof type);
  const text = known ? err.message : "An unexpected error occurred. See the reviewer logs.";
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

export function createReviewer({
  config,
  hosts,
  review = runReview,
  checkout = prepareCheckout,
  deploy = runDeployCommand,
  log = console,
  clock = Date.now,
  actOnRequests = true,
}) {
  const state = { runs: [], fetchedAt: 0, errors: [], accounts: {} };
  const logins = new Map();
  const cache = new Map(); // host.key -> Map(number -> { updatedAt, comments })
  const dirty = new Set(); // `${host.key}#${number}`: refetch comments next time
  const handled = new Set(); // `${run.id}:${phase}`: never act twice on the same thing
  const staleMs = (config.engine.timeoutMinutes + 10) * 60_000;
  let queue = Promise.resolve();
  let refreshing = null;
  let timer = null;
  let stopped = false;

  async function loginOf(host) {
    if (!logins.has(host.key)) logins.set(host.key, await host.whoami());
    return logins.get(host.key);
  }

  async function commentsFor(host, pull) {
    const perHost = cache.get(host.key) ?? cache.set(host.key, new Map()).get(host.key);
    const cached = perHost.get(pull.number);
    const pullKey = `${host.key}#${pull.number}`;
    // Recently active pull requests are always refetched: the host's "updated at" has
    // one-second resolution, and a comment can land right after we looked.
    const reusable = cached && cached.updatedAt === pull.updatedAt && !dirty.has(pullKey) && clock() - pull.updatedAt > RECENT_MS;
    if (reusable) return cached.comments;
    const comments = await host.listComments(pull.number);
    dirty.delete(pullKey);
    perHost.set(pull.number, { updatedAt: pull.updatedAt, comments });
    return comments;
  }

  async function refreshOnce() {
    const runs = [];
    const errors = [];
    for (const host of hosts) {
      try {
        const botLogin = await loginOf(host);
        state.accounts[host.key] = botLogin;
        const pulls = await host.listPulls(clock() - config.historyDays * DAY_MS);
        for (const pull of pulls) {
          const comments = await commentsFor(host, pull);
          runs.push(
            ...buildRuns(pull, comments, {
              botLogin,
              commands: config.commands,
              isApprover: (login) => mayApprove({ login, botLogin, config }),
              now: clock(),
              staleMs,
            }),
          );
        }
      } catch (err) {
        errors.push({ repo: host.key, message: err.message });
        log.error(`[bakul] ${host.key}: ${err.message}`);
      }
    }
    state.runs = runs.sort((a, b) => b.requestedAt - a.requestedAt);
    state.errors = errors;
    state.fetchedAt = clock();
  }

  function refresh() {
    refreshing ??= refreshOnce().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  /** Show a step on the dashboard right away instead of at the next poll. Never blocks the work itself. */
  function publish(host, run) {
    dirty.add(host.key + "#" + run.number);
    (refreshing ?? Promise.resolve()).then(() => refresh()).catch(() => {});
  }

  const hostOf = (run) => hosts.find((host) => host.key === `${run.host}:${run.repo}`);

  async function mergeAndReport(host, run, pull, sha, approvedBy) {
    const post = (body) => host.postComment(run.number, body);
    const result = await host.merge(run.number, { sha, method: config.merge.method });
    if (!result.ok) {
      await post(statusComment({ requestId: run.requestId, state: "failed", message: mergeFailedMessage({ reason: publicReason(new HostError(result.error)), commands: config.commands }) }));
      return;
    }
    await post(statusComment({ requestId: run.requestId, state: "merged", sha: result.sha, message: mergedMessage({ targetBranch: pull.targetBranch, sha: result.sha, approvedBy }) }));
    log.info(`[bakul] merged ${run.repo}${run.ref} into ${pull.targetBranch}`);

    const command = config.deploy[pull.targetBranch];
    if (!command) return;
    const outcome = await deploy(command, {
      BAKUL_HOST: run.host,
      BAKUL_REPO: run.repo,
      BAKUL_PULL_NUMBER: String(run.number),
      BAKUL_TARGET_BRANCH: pull.targetBranch,
      BAKUL_MERGE_SHA: result.sha ?? "",
    });
    await post(deployComment({ requestId: run.requestId, ok: outcome.ok, targetBranch: pull.targetBranch, exitCode: outcome.exitCode }));
  }

  async function handleRequest(host, run) {
    const post = (body) => host.postComment(run.number, body);
    const failed = (reason) =>
      post(statusComment({ requestId: run.requestId, state: "failed", message: reviewFailedMessage({ reason, commands: config.commands }) }));

    const isMember = await host.isMember({ author: run.requester, authorId: run.requesterId, memberHint: run.memberHint });
    if (!mayRequest({ login: run.requester, isMember, config, botLogin: await loginOf(host) })) {
      await post(statusComment({ requestId: run.requestId, state: "denied", message: deniedMessage({ requester: run.requester }) }));
      return;
    }

    const pull = await host.getPull(run.number);
    if (pull.state !== "open") return failed(`This pull request is ${pull.state}, so there is nothing to review.`);

    await post(startedComment({ requestId: run.requestId, requester: run.requester, sha: pull.headSha }));
    log.info(`[bakul] reviewing ${run.repo}${run.ref} for ${run.requester}`);
    publish(host, run);

    const tree = await checkout({ host, pull, workDir: config.workDir, maxDiffBytes: config.engine.maxDiffBytes });
    if (!tree.diff.trim()) return failed("There are no changes between the source and target branch.");

    const { review: result, costUsd, durationMs } = await review({ config, pull, run, checkout: tree });
    const outcome = decide({ review: result, targetBranch: pull.targetBranch, config });
    // The review is tied to the commit that was actually checked out, and only that commit can be merged.
    await post(reviewComment({ requestId: run.requestId, requester: run.requester, pull, sha: tree.headSha, review: result, outcome, commands: config.commands, costUsd, durationMs }));
    publish(host, run);
    if (outcome.decision === "merge") await mergeAndReport(host, run, pull, tree.headSha, null);
  }

  async function handleApproval(host, run) {
    const post = (body) => host.postComment(run.number, body);
    const failed = (reason) =>
      post(statusComment({ requestId: run.requestId, state: "failed", message: mergeFailedMessage({ reason, commands: config.commands }) }));

    const pull = await host.getPull(run.number);
    if (pull.state !== "open") return failed(`This pull request is ${pull.state}.`);
    if (pull.headSha !== run.headSha) return failed("New commits were pushed after the review, so the approval no longer applies.");
    await mergeAndReport(host, run, pull, run.headSha, run.approval.by);
  }

  function schedule(run, phase, handler) {
    const key = `${run.id}:${phase}`;
    if (handled.has(key)) return;
    handled.add(key);
    const host = hostOf(run);
    queue = queue
      .then(async () => {
        try {
          await handler(host, run);
        } catch (err) {
          log.error(`[bakul] ${run.repo}${run.ref} (${phase}): ${err.stack ?? err.message}`);
          const message = reviewFailedMessage({ reason: publicReason(err), commands: config.commands });
          await host.postComment(run.number, statusComment({ requestId: run.requestId, state: "failed", message })).catch(() => {});
        } finally {
          dirty.add(`${host.key}#${run.number}`);
        }
      })
      .then(() => refresh())
      .catch(() => {});
  }

  function act() {
    if (!actOnRequests) return;
    // Oldest first, so requests are served in the order they were made.
    for (const run of [...state.runs].reverse()) {
      if (run.status === "queued") schedule(run, "review", handleRequest);
      else if (run.status === "awaiting_approval" && run.approval) schedule(run, "approve", handleApproval);
    }
  }

  async function tick() {
    await refresh();
    act();
  }

  return {
    getState: () => state,
    refresh,
    tick,
    /** Resolves when everything scheduled so far has finished. Used by tests and one-shot commands. */
    idle: () => queue,

    /** Ask for a review by posting the review command on a pull request (used by the dashboard and CLI). */
    async requestReview(url, note = "") {
      const parsed = parsePullUrl(url);
      if (!parsed) throw new RequestError("That is not a pull request or merge request URL.");
      const repo = matchRepo(parsed, config.repos);
      if (!repo) throw new RequestError(`${parsed.repo} is not one of the repositories in the config.`);
      const host = hosts.find((h) => h.key === `${repo.host}:${repo.repo}`);
      const body = note.trim() ? `${config.commands.review} ${note.trim()}` : config.commands.review;
      const comment = await host.postComment(parsed.number, body);
      dirty.add(`${host.key}#${parsed.number}`);
      return { ...comment, repo: repo.repo, number: parsed.number, ref: `${host.kind === "gitlab" ? "!" : "#"}${parsed.number}` };
    },

    start() {
      stopped = false;
      const loop = async () => {
        if (stopped) return;
        await tick().catch((err) => log.error(`[bakul] ${err.message}`));
        if (!stopped) timer = setTimeout(loop, config.pollSeconds * 1000);
      };
      loop();
    },

    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
