import assert from "node:assert/strict";
import { test } from "node:test";

import { ReviewFormatError, normalizeReview, parseReviewOutput } from "../src/review.js";

const valid = {
  verdict: "approve",
  summary: "Looks fine.",
  risk: "low",
  blastRadius: "low",
  findings: [
    { severity: "nit", title: "Typo in comment" },
    { severity: "HIGH", category: "Security", file: "src/a.js", line: 12, title: "Unchecked input", detail: "d", suggestion: "s" },
  ],
  verified: ["read the diff"],
  notVerified: [],
};

test("a valid review is normalized and sorted by severity", () => {
  const review = normalizeReview(valid);
  assert.deepEqual(review.findings.map((f) => f.severity), ["high", "nit"]);
  assert.equal(review.findings[0].category, "security");
  assert.equal(review.findings[1].category, "correctness");
  assert.equal(review.findings[1].file, null);
  assert.equal(review.findings[1].line, null);
});

test("the review is read from the last json block of the message", () => {
  const draft = JSON.stringify({ ...valid, verdict: "request_changes" });
  const output = `Thinking out loud.\n\n\`\`\`json\n${draft}\n\`\`\`\n\nFinal answer:\n\n\`\`\`json\n${JSON.stringify(valid, null, 2)}\n\`\`\``;
  assert.equal(parseReviewOutput(output).verdict, "approve");
  assert.equal(parseReviewOutput(JSON.stringify(valid)).verdict, "approve");
});

test("anything that is not a valid review is rejected", () => {
  assert.throws(() => parseReviewOutput("LGTM, ship it!"), ReviewFormatError);
  assert.throws(() => parseReviewOutput("```json\n{ broken\n```"), ReviewFormatError);
  assert.throws(() => normalizeReview({ ...valid, verdict: "ship_it" }), /verdict/);
  assert.throws(() => normalizeReview({ ...valid, summary: "  " }), /summary/);
  assert.throws(() => normalizeReview({ ...valid, findings: "none" }), /findings must be a list/);
  assert.throws(() => normalizeReview({ ...valid, findings: [{ severity: "blocker", title: "x" }] }), /severity/);
  assert.throws(() => normalizeReview({ ...valid, findings: [{ severity: "high" }] }), /title/);
  assert.throws(() => normalizeReview({ ...valid, risk: "extreme" }), /risk/);
  assert.throws(() => normalizeReview([valid]), ReviewFormatError);
});

test("oversized fields are clipped rather than trusted", () => {
  const review = normalizeReview({ ...valid, summary: "x".repeat(10_000), verified: Array(50).fill("checked") });
  assert.equal(review.summary.length, 3000);
  assert.equal(review.verified.length, 20);
});
