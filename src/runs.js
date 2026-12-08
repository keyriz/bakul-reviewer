/**
 * Rebuild review runs from pull request comments. Pure: no network, no clock unless passed in.
 *
 * A "run" starts at one `/bakulreview` comment. Everything the reviewer did for it is found
 * through marker comments that point back at that comment's id. Markers are trusted only
 * when the reviewer account wrote them, so nobody else can forge a status.
 */

import { DEFAULT_COMMANDS, decodeMarker, parseCommand, stripMarker } from "./protocol.js";

/** Dashboard groups: every status belongs to exactly one bucket. */
export const BUCKET_OF = Object.freeze({
  queued: "waiting",
  reviewing: "processing",
  merging: "processing",
  awaiting_approval: "waiting",
  merged: "merged",
  blocked: "blocked",
  failed: "blocked",
  denied: "blocked",
  superseded: "blocked",
});

const FINAL = new Set(["merged", "blocked", "failed", "denied", "superseded"]);
const DECISION_STATUS = { block: "blocked", merge: "merging", await_approval: "awaiting_approval" };
const END_STATES = new Set(["merged", "failed", "denied"]);

export const isFinal = (run) => FINAL.has(run.status);

const sameUser = (a, b) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
const firstLine = (text) => text.split("\n").find((line) => line.trim())?.trim() ?? "";

function applyMarker(run, marker, comment) {
  const text = stripMarker(comment.body);
  run.messages.push({ id: comment.id, date: comment.createdAt, url: comment.url ?? null, type: marker.type, text });
  run.lastActivityAt = comment.createdAt;
  // Headings, emphasis and code ticks are noise in a one-line summary.
  run.summary = firstLine(text).replace(/^#+\s*/, "").replace(/\*\*|`/g, "");
  if (isFinal(run) && marker.type !== "deploy") return;

  if (marker.type === "started") {
    run.status = "reviewing";
    run.startedAt = comment.createdAt;
    run.headSha = marker.sha ?? run.headSha;
  } else if (marker.type === "review") {
    run.status = DECISION_STATUS[marker.decision] ?? "failed";
    run.reviewedAt = comment.createdAt;
    run.headSha = marker.sha ?? run.headSha;
    run.counts = marker.counts ?? null;
    run.costUsd = typeof marker.cost === "number" ? marker.cost : null;
    if (isFinal(run)) run.finishedAt = comment.createdAt;
  } else if (marker.type === "status" && END_STATES.has(marker.state)) {
    run.status = marker.state;
    run.finishedAt = comment.createdAt;
    run.mergeSha = marker.sha ?? null;
  } else if (marker.type === "deploy") {
    run.deploy = marker.state === "ok" ? "ok" : "failed";
  }
}

/**
 * @param pull      { key, host, repo, number, ref, title, url, author, sourceBranch, targetBranch, headSha, state }
 * @param comments  [{ id, author, authorId, memberHint, body, createdAt (ms), url }]
 * @param options   { botLogin, commands, isApprover(login), now (ms), staleMs }
 * @returns runs for this pull request, oldest first
 */
export function buildRuns(pull, comments, options) {
  const { botLogin, commands = DEFAULT_COMMANDS, isApprover = () => false, now = Date.now(), staleMs = 30 * 60_000 } = options;
  const ordered = [...comments].sort((a, b) => a.createdAt - b.createdAt || String(a.id).localeCompare(String(b.id)));
  const runs = [];
  const byRequest = new Map();

  for (const comment of ordered) {
    const marker = sameUser(comment.author, botLogin) ? decodeMarker(comment.body) : null;
    if (marker) {
      const run = byRequest.get(String(marker.request));
      if (run) applyMarker(run, marker, comment);
      continue;
    }

    const command = parseCommand(comment.body, commands);
    if (!command) continue;

    if (command.name === "review") {
      const run = {
        id: `${pull.key}#${pull.number}:${comment.id}`,
        requestId: String(comment.id),
        host: pull.host,
        repo: pull.repo,
        number: pull.number,
        ref: pull.ref,
        title: pull.title,
        url: pull.url,
        author: pull.author,
        sourceBranch: pull.sourceBranch,
        targetBranch: pull.targetBranch,
        requester: comment.author,
        requesterId: comment.authorId ?? null,
        memberHint: comment.memberHint ?? null,
        requestUrl: comment.url ?? null,
        requestedAt: comment.createdAt,
        note: command.note,
        status: "queued",
        headSha: null,
        counts: null,
        costUsd: null,
        approval: null,
        deploy: null,
        mergeSha: null,
        startedAt: null,
        reviewedAt: null,
        finishedAt: null,
        lastActivityAt: comment.createdAt,
        summary: "",
        messages: [],
      };
      runs.push(run);
      byRequest.set(run.requestId, run);
    } else if (command.name === "approve" && isApprover(comment.author)) {
      // An approval applies to the newest review that is waiting for one at this point in time.
      const waiting = runs.findLast((run) => run.status === "awaiting_approval" && !run.approval);
      if (waiting) waiting.approval = { by: comment.author, commentId: String(comment.id), at: comment.createdAt };
    }
  }

  runs.forEach((run, index) => {
    const newer = runs[index + 1];
    const replaceable = run.status === "queued" || (run.status === "awaiting_approval" && !run.approval);
    if (newer && replaceable) {
      // A newer request on the same pull request replaces one that has not been acted on yet.
      run.status = "superseded";
      run.finishedAt = newer.requestedAt;
      run.summary = "Superseded by a newer review request.";
    } else if ((run.status === "reviewing" || run.status === "merging") && now - run.lastActivityAt > staleMs) {
      // The reviewer went away mid-run (crash, restart). Nothing was merged; ask again.
      run.status = "failed";
      run.finishedAt = run.lastActivityAt + staleMs;
      run.summary = "The reviewer stopped responding. Request the review again.";
    }
    run.bucket = BUCKET_OF[run.status];
  });

  return runs;
}

/** Find a run by its id, a pull request URL, or a "#12" / "!12" style reference. Newest wins. */
export function findRun(runs, ref) {
  const key = String(ref ?? "").trim().replace(/\/$/, "");
  if (!key) return null;
  const newestFirst = [...runs].sort((a, b) => b.requestedAt - a.requestedAt);
  return (
    newestFirst.find((run) => run.id === key || run.requestId === key) ??
    newestFirst.find((run) => run.url.replace(/\/$/, "") === key) ??
    newestFirst.find((run) => run.ref === key || String(run.number) === key.replace(/^[#!]/, "")) ??
    null
  );
}
