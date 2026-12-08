import assert from "node:assert/strict";
import { test } from "node:test";

import { encodeMarker } from "../src/protocol.js";
import { buildRuns, findRun } from "../src/runs.js";

const BOT = "bakul-bot";
const T0 = Date.UTC(2026, 0, 5, 9, 0, 0);
const pull = {
  key: "github:acme/shop", host: "github", repo: "acme/shop", number: 12, ref: "#12",
  title: "Add coupons", url: "https://github.com/acme/shop/pull/12", author: "sari",
  sourceBranch: "feat/coupons", targetBranch: "develop", headSha: "abc1234", state: "open",
};

let nextId = 1;
const comment = (author, body, minutes) => ({ id: String(nextId++), author, authorId: author, memberHint: true, body, createdAt: T0 + minutes * 60_000, url: `${pull.url}#c${nextId}` });
const bot = (text, marker, minutes) => comment(BOT, `${text}\n\n${encodeMarker(marker)}`, minutes);
const build = (comments, extra = {}) => buildRuns(pull, comments, { botLogin: BOT, now: T0 + 60 * 60_000, isApprover: (login) => login === "dewi", ...extra });

test("a request with no answer yet is queued", () => {
  const request = comment("sari", "/bakulreview please", 0);
  const [run] = build([request]);
  assert.equal(run.status, "queued");
  assert.equal(run.bucket, "waiting");
  assert.equal(run.requester, "sari");
  assert.equal(run.note, "please");
  assert.equal(run.id, `github:acme/shop#12:${request.id}`);
});

test("a full run is rebuilt from the reviewer's comments", () => {
  const request = comment("sari", "/bakulreview", 0);
  const counts = { critical: 0, high: 0, medium: 0, low: 1, nit: 0 };
  const [run] = build([
    request,
    bot("👀 **Review started**", { type: "started", request: request.id, sha: "abc1234" }, 1),
    bot("## 🟢 LGTM: no blocking findings", { type: "review", request: request.id, sha: "abc1234", decision: "merge", counts, cost: 0.3 }, 3),
    bot("✅ **Merged** into `develop`.", { type: "status", request: request.id, state: "merged", sha: "fff0000" }, 4),
    bot("🚀 **Deploy finished**", { type: "deploy", request: request.id, state: "ok" }, 6),
  ]);
  assert.equal(run.status, "merged");
  assert.equal(run.bucket, "merged");
  assert.equal(run.headSha, "abc1234");
  assert.equal(run.mergeSha, "fff0000");
  assert.deepEqual(run.counts, counts);
  assert.equal(run.costUsd, 0.3);
  assert.equal(run.deploy, "ok");
  assert.equal(run.finishedAt, T0 + 4 * 60_000);
  assert.equal(run.messages.length, 4);
  assert.equal(run.summary, "🚀 Deploy finished");
});

test("a blocking review ends the run", () => {
  const request = comment("sari", "/bakulreview", 0);
  const [run] = build([request, bot("## 🔴 Changes requested", { type: "review", request: request.id, sha: "abc1234", decision: "block", counts: {} }, 2)]);
  assert.equal(run.status, "blocked");
  assert.equal(run.bucket, "blocked");
  assert.ok(run.finishedAt);
});

test("markers written by anyone but the reviewer account are ignored", () => {
  const request = comment("sari", "/bakulreview", 0);
  const forged = comment("mallory", `done\n\n${encodeMarker({ type: "status", request: request.id, state: "merged" })}`, 1);
  const [run] = build([request, forged]);
  assert.equal(run.status, "queued");
  assert.equal(run.messages.length, 0);
});

test("only an approver's command approves, and only a waiting review", () => {
  const request = comment("sari", "/bakulreview", 0);
  const review = bot("## 🟢 LGTM", { type: "review", request: request.id, sha: "abc1234", decision: "await_approval", counts: {} }, 2);

  const [ignored] = build([request, review, comment("sari", "/bakulapprove", 3)]);
  assert.equal(ignored.status, "awaiting_approval");
  assert.equal(ignored.approval, null);

  const [approved] = build([request, review, comment("dewi", "/bakulapprove", 3)]);
  assert.equal(approved.approval.by, "dewi");
  assert.equal(approved.bucket, "waiting");

  const [early] = build([request, comment("dewi", "/bakulapprove", 1), review]);
  assert.equal(early.approval, null);
});

test("a newer request supersedes one that was not acted on", () => {
  const first = comment("sari", "/bakulreview", 0);
  const second = comment("sari", "/bakulreview", 5);
  const [older, newer] = build([first, second]);
  assert.equal(older.status, "superseded");
  assert.equal(newer.status, "queued");
});

test("a review that went silent is marked failed", () => {
  const request = comment("sari", "/bakulreview", 0);
  const started = bot("👀 **Review started**", { type: "started", request: request.id, sha: "abc1234" }, 1);
  const [fresh] = build([request, started], { now: T0 + 10 * 60_000 });
  assert.equal(fresh.status, "reviewing");
  const [stale] = build([request, started], { now: T0 + 45 * 60_000 });
  assert.equal(stale.status, "failed");
  assert.match(stale.summary, /stopped responding/);
});

test("once a run is final, later status markers cannot change it", () => {
  const request = comment("sari", "/bakulreview", 0);
  const [run] = build([
    request,
    bot("## 🔴 Changes requested", { type: "review", request: request.id, sha: "abc1234", decision: "block", counts: {} }, 2),
    bot("✅ **Merged**", { type: "status", request: request.id, state: "merged" }, 3),
  ]);
  assert.equal(run.status, "blocked");
});

test("findRun accepts an id, a URL, or a short reference", () => {
  const runs = build([comment("sari", "/bakulreview", 0), comment("sari", "/bakulreview", 5)]);
  assert.equal(findRun(runs, runs[0].id), runs[0]);
  assert.equal(findRun(runs, "https://github.com/acme/shop/pull/12/"), runs[1]);
  assert.equal(findRun(runs, "#12"), runs[1]);
  assert.equal(findRun(runs, "12"), runs[1]);
  assert.equal(findRun(runs, "#99"), null);
});
