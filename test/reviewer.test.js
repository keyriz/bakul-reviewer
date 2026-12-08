import assert from "node:assert/strict";
import { test } from "node:test";

import { normalizeConfig } from "../src/config.js";
import { EngineError } from "../src/engine.js";
import { createMemoryHost } from "../src/hosts/memory.js";
import { decodeMarker } from "../src/protocol.js";
import { RequestError, createReviewer } from "../src/reviewer.js";

const CLEAN = { verdict: "approve", summary: "Small and safe.", risk: "low", blastRadius: "low", findings: [], verified: [], notVerified: [] };
const BLOCKING = {
  ...CLEAN,
  verdict: "request_changes",
  findings: [{ severity: "high", category: "security", file: "src/a.js", line: 3, title: "Missing authorization check", detail: "", suggestion: "" }],
};
const quiet = { info() {}, error() {} };

/** One GitHub-like repository, one open pull request, and a reviewer wired to fakes. */
function setup({ targetBranch = "develop", review = CLEAN, config: extra = {}, members = ["sari", "dewi", "bakul-bot"], ...options } = {}) {
  const config = normalizeConfig({ repos: [{ host: "github", repo: "acme/shop", baseUrl: "https://github.example" }], maintainers: ["dewi"], ...extra }, {});
  const host = createMemoryHost({ kind: "github", repo: "acme/shop", members });
  host.addPull({ number: 12, title: "Add coupons", author: "sari", sourceBranch: "feat/coupons", targetBranch, headSha: "abc1234567" });
  const calls = { review: 0, deploy: [] };
  const reviewer = createReviewer({
    config,
    hosts: [host],
    log: quiet,
    checkout: async ({ pull }) => ({ dir: "/sandbox", headSha: pull.headSha, baseSha: "000", diff: "diff --git a/x b/x", diffTruncated: false, files: "M\tx", stat: "1 file changed" }),
    review: async () => {
      calls.review += 1;
      if (review instanceof Error) throw review;
      return { review, costUsd: 0.1, durationMs: 1000 };
    },
    deploy: async (command, env) => {
      calls.deploy.push({ command, env });
      return { ok: true, exitCode: 0 };
    },
    ...options,
  });
  const settle = async () => {
    await reviewer.tick();
    await reviewer.idle();
  };
  const markers = () => host.commentsOf(12).map((comment) => decodeMarker(comment.body)).filter(Boolean);
  const run = () => reviewer.getState().runs[0];
  return { config, host, reviewer, calls, settle, markers, run };
}

test("a clean review of an unprotected branch is merged", async () => {
  const { host, settle, markers, run, calls } = setup();
  host.addComment(12, "sari", "/bakulreview");
  await settle();

  assert.deepEqual(markers().map((m) => m.type), ["started", "review", "status"]);
  assert.equal(markers()[1].decision, "merge");
  assert.equal(markers()[2].state, "merged");
  assert.equal((await host.getPull(12)).state, "merged");
  assert.equal(run().status, "merged");
  assert.equal(run().requester, "sari");
  assert.equal(calls.review, 1);
});

test("a blocking finding stops the merge", async () => {
  const { host, settle, markers, run } = setup({ review: BLOCKING });
  host.addComment(12, "sari", "/bakulreview");
  await settle();

  assert.deepEqual(markers().map((m) => m.type), ["started", "review"]);
  assert.equal(markers()[1].decision, "block");
  assert.equal((await host.getPull(12)).state, "open");
  assert.equal(run().status, "blocked");
  assert.match(host.commentsOf(12).at(-1).body, /Missing authorization check/);
});

test("a protected branch waits for a maintainer, and only a maintainer can approve", async () => {
  const { host, settle, run } = setup({ targetBranch: "main" });
  host.addComment(12, "sari", "/bakulreview");
  await settle();
  assert.equal(run().status, "awaiting_approval");
  assert.equal((await host.getPull(12)).state, "open");

  host.addComment(12, "sari", "/bakulapprove");
  await settle();
  assert.equal(run().status, "awaiting_approval");
  assert.equal((await host.getPull(12)).state, "open");

  host.addComment(12, "dewi", "/bakulapprove");
  await settle();
  assert.equal(run().status, "merged");
  assert.equal((await host.getPull(12)).state, "merged");
  assert.match(host.commentsOf(12).at(-1).body, /approved by @dewi/);
});

test("an approval does not cover commits pushed after the review", async () => {
  const { host, settle, run } = setup({ targetBranch: "main" });
  host.addComment(12, "sari", "/bakulreview");
  await settle();
  host.push(12, "fff9999999");
  host.addComment(12, "dewi", "/bakulapprove");
  await settle();

  assert.equal(run().status, "failed");
  assert.equal((await host.getPull(12)).state, "open");
  assert.match(host.commentsOf(12).at(-1).body, /New commits were pushed after the review/);
});

test("a merge the host refuses is reported, not retried", async () => {
  const { host, settle, run, calls } = setup();
  const merge = host.merge;
  host.merge = async () => ({ ok: false, error: "Required status check is failing" });
  host.addComment(12, "sari", "/bakulreview");
  await settle();
  host.merge = merge;
  await settle();

  assert.equal(run().status, "failed");
  assert.equal((await host.getPull(12)).state, "open");
  assert.match(host.commentsOf(12).at(-1).body, /Merge failed:\*\* Required status check is failing\./);
  assert.equal(calls.review, 1);
});

test("someone who is not allowed to request is turned down before any review", async () => {
  const { host, settle, run, calls, markers } = setup();
  host.addComment(12, "stranger", "/bakulreview");
  await settle();

  assert.equal(run().status, "denied");
  assert.deepEqual(markers().map((m) => m.state), ["denied"]);
  assert.equal(calls.review, 0);
  assert.equal((await host.getPull(12)).state, "open");
});

test("an engine failure never merges, and unknown errors are not echoed publicly", async () => {
  const known = setup({ review: new EngineError("The review engine did not return JSON.") });
  known.host.addComment(12, "sari", "/bakulreview");
  await known.settle();
  assert.equal(known.run().status, "failed");
  assert.match(known.host.commentsOf(12).at(-1).body, /did not return JSON/);
  assert.equal((await known.host.getPull(12)).state, "open");

  const unknown = setup({ review: new Error("ENOENT: /home/someone/.secrets/path") });
  unknown.host.addComment(12, "sari", "/bakulreview");
  await unknown.settle();
  assert.equal(unknown.run().status, "failed");
  assert.equal(unknown.host.commentsOf(12).at(-1).body.includes(".secrets"), false);
  assert.equal((await unknown.host.getPull(12)).state, "open");
});

test("a request is acted on exactly once, even across many polls", async () => {
  const { host, settle, calls } = setup({ review: BLOCKING });
  host.addComment(12, "sari", "/bakulreview");
  await settle();
  await settle();
  await settle();
  assert.equal(calls.review, 1);
  assert.equal(host.commentsOf(12).length, 3);
});

test("a second request after a fix gets its own review", async () => {
  const { host, settle, calls } = setup({ review: BLOCKING });
  host.addComment(12, "sari", "/bakulreview");
  await settle();
  host.push(12, "bbb2222222");
  host.addComment(12, "sari", "/bakulreview fixed");
  await settle();
  assert.equal(calls.review, 2);
});

test("the deploy command for the target branch runs after the merge", async () => {
  const { host, settle, calls, run, markers } = setup({ config: { deploy: { develop: "make deploy-dev" } } });
  host.addComment(12, "sari", "/bakulreview");
  await settle();

  assert.equal(calls.deploy.length, 1);
  assert.equal(calls.deploy[0].command, "make deploy-dev");
  assert.equal(calls.deploy[0].env.BAKUL_TARGET_BRANCH, "develop");
  assert.equal(calls.deploy[0].env.BAKUL_PULL_NUMBER, "12");
  assert.equal(markers().at(-1).type, "deploy");
  assert.equal(run().deploy, "ok");
});

test("a closed pull request is not reviewed", async () => {
  const { host, settle, calls, run } = setup();
  host.addComment(12, "sari", "/bakulreview");
  host.setState(12, "closed");
  await settle();
  assert.equal(run().status, "failed");
  assert.equal(calls.review, 0);
});

test("watch-only mode shows requests but never acts on them", async () => {
  const { host, settle, calls, run } = setup({ actOnRequests: false });
  host.addComment(12, "sari", "/bakulreview");
  await settle();
  assert.equal(run().status, "queued");
  assert.equal(calls.review, 0);
  assert.equal(host.commentsOf(12).length, 1);
});

test("requestReview posts the command on a configured repository only", async () => {
  const { host, reviewer, settle, run } = setup();
  await assert.rejects(() => reviewer.requestReview("https://example.com/whatever"), RequestError);
  await assert.rejects(() => reviewer.requestReview("https://github.example/acme/other/pull/1"), /not one of the repositories/);

  const posted = await reviewer.requestReview("https://github.example/acme/shop/pull/12", "check the migration");
  assert.equal(posted.number, 12);
  assert.equal(host.commentsOf(12)[0].body, "/bakulreview check the migration");
  await settle();
  assert.equal(run().status, "merged");
  assert.equal(run().note, "check the migration");
});

test("a host that cannot be reached is reported as an error, not a crash", async () => {
  const { host, reviewer } = setup();
  host.listPulls = async () => {
    throw new Error("Network error calling github.example: timeout");
  };
  await reviewer.tick();
  assert.deepEqual(reviewer.getState().errors, [{ repo: "github:acme/shop", message: "Network error calling github.example: timeout" }]);
});
