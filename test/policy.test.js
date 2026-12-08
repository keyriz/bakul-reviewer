import assert from "node:assert/strict";
import { test } from "node:test";

import { normalizeConfig } from "../src/config.js";
import { decide, isProtected, mayApprove, mayRequest } from "../src/policy.js";

const baseConfig = (extra = {}) => normalizeConfig({ repos: [{ host: "github", repo: "acme/shop" }], ...extra }, {});
const review = (verdict, severities) => ({ verdict, findings: severities.map((severity) => ({ severity })) });

test("protected branch patterns support wildcards", () => {
  const patterns = ["main", "release/*"];
  assert.equal(isProtected("main", patterns), true);
  assert.equal(isProtected("release/1.2", patterns), true);
  assert.equal(isProtected("maintenance", patterns), false);
  assert.equal(isProtected("develop", patterns), false);
});

test("a clean review merges into an unprotected branch", () => {
  const outcome = decide({ review: review("approve", ["low", "nit"]), targetBranch: "develop", config: baseConfig() });
  assert.equal(outcome.decision, "merge");
  assert.equal(outcome.counts.low, 1);
});

test("a clean review of a protected branch waits for a maintainer", () => {
  const outcome = decide({ review: review("approve", []), targetBranch: "main", config: baseConfig() });
  assert.equal(outcome.decision, "await_approval");
});

test("with automatic merging off, every clean review waits", () => {
  const outcome = decide({ review: review("approve", []), targetBranch: "develop", config: baseConfig({ merge: { auto: false } }) });
  assert.equal(outcome.decision, "await_approval");
});

test("blocking findings win over an approving verdict", () => {
  const outcome = decide({ review: review("approve", ["high"]), targetBranch: "develop", config: baseConfig() });
  assert.equal(outcome.decision, "block");
  assert.match(outcome.reasons[0], /1 high/);
});

test("an objection without a graded finding fails closed", () => {
  const outcome = decide({ review: review("request_changes", []), targetBranch: "develop", config: baseConfig() });
  assert.equal(outcome.decision, "block");
  const lowOnly = decide({ review: review("request_changes", ["low"]), targetBranch: "develop", config: baseConfig() });
  assert.equal(lowOnly.decision, "block");
});

test("a severity the maintainer tolerates does not block on its own", () => {
  const config = baseConfig({ merge: { blockOn: ["critical", "high"] } });
  const outcome = decide({ review: review("request_changes", ["medium"]), targetBranch: "develop", config });
  assert.equal(outcome.decision, "merge");
});

test("who may request a review", () => {
  assert.equal(mayRequest({ login: "sari", isMember: true, config: baseConfig() }), true);
  assert.equal(mayRequest({ login: "stranger", isMember: false, config: baseConfig() }), false);
  assert.equal(mayRequest({ login: "stranger", isMember: false, config: baseConfig({ requesters: "anyone" }) }), true);
  const listed = baseConfig({ requesters: ["sari"] });
  assert.equal(mayRequest({ login: "Sari", isMember: false, config: listed }), true);
  assert.equal(mayRequest({ login: "bima", isMember: true, config: listed }), false);
  assert.equal(mayRequest({ login: "Bakul-Bot", isMember: false, config: listed, botLogin: "bakul-bot" }), true);
});

test("who may approve a protected merge", () => {
  assert.equal(mayApprove({ login: "bakul-bot", botLogin: "bakul-bot", config: baseConfig() }), true);
  assert.equal(mayApprove({ login: "sari", botLogin: "bakul-bot", config: baseConfig() }), false);
  const config = baseConfig({ maintainers: ["dewi"] });
  assert.equal(mayApprove({ login: "Dewi", botLogin: "bakul-bot", config }), true);
  assert.equal(mayApprove({ login: "bakul-bot", botLogin: "bakul-bot", config }), false);
});
