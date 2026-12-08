/**
 * `bakul serve --demo`: the real reviewer running against in-memory hosts and a canned
 * review engine. Nothing leaves your machine and no token or Claude login is needed.
 * All repositories, people, and findings here are made up.
 */

import { normalizeConfig } from "./config.js";
import { createMemoryHost } from "./hosts/memory.js";
import { decide } from "./policy.js";
import { mergedMessage, reviewComment, startedComment, statusComment } from "./render.js";
import { normalizeReview } from "./review.js";
import { createReviewer } from "./reviewer.js";

const MINUTE = 60_000;
const REVIEW_SECONDS = 7;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const CLEAN_REVIEW = normalizeReview({
  verdict: "approve",
  summary:
    "Rounds cart totals with the currency's own number of decimals instead of always two. The change is small, covered by new tests for JPY and KRW, and the only shared helper it touches keeps its signature.",
  risk: "low",
  blastRadius: "medium",
  findings: [
    {
      severity: "low",
      category: "maintainability",
      file: "src/cart/money.js",
      line: 18,
      title: "Currency decimals table duplicates the one in `src/checkout/format.js`",
      detail: "Both tables must be edited together when a currency is added. They agree today.",
      suggestion: "Export the table from one module and import it in the other.",
    },
  ],
  verified: [
    "`roundMoney()` has 3 callers; all pass a currency code and none depend on two-decimal output.",
    "New tests assert on computed totals for JPY, KRW and USD.",
  ],
  notVerified: ["The test suite was not run; the review is read-only."],
});

const BLOCKING_REVIEW = normalizeReview({
  verdict: "request_changes",
  summary:
    "Adds `POST /refunds`. The happy path is correct, but the handler never checks that the payment belongs to the caller, and a repeated request refunds twice.",
  risk: "high",
  blastRadius: "medium",
  findings: [
    {
      severity: "high",
      category: "security",
      file: "src/refunds/handler.js",
      line: 31,
      title: "Any authenticated user can refund any payment",
      detail: "The payment is loaded by id from the request body and refunded without comparing `payment.merchantId` to the caller's merchant. Entry point: request body. Sink: `gateway.refund()`.",
      suggestion: "Load the payment scoped to the caller's merchant, and return 404 when it is not found.",
    },
    {
      severity: "medium",
      category: "correctness",
      file: "src/refunds/handler.js",
      line: 44,
      title: "No idempotency: a retried request issues a second refund",
      detail: "The handler does not record the request id, so a client retry after a timeout refunds the same payment again.",
      suggestion: "Require an `Idempotency-Key` header and store it with the refund.",
    },
  ],
  verified: ["Read the handler, the route registration, and the payment repository."],
  notVerified: ["Whether the gateway itself rejects duplicate refunds."],
});

const PROTECTED_REVIEW = normalizeReview({
  verdict: "approve",
  summary: "Raises the checkout HTTP timeout from 5s to 8s and limits retries to 2 with backoff. Configuration only; no logic change.",
  risk: "medium",
  blastRadius: "low",
  findings: [],
  verified: ["The new values are read in one place, `src/checkout/client.js`.", "Retries stay bounded."],
  notVerified: ["The effect on checkout latency under load."],
});

function seed(hosts, config, now) {
  const [github, gitlab] = hosts;
  const commands = config.commands;
  const record = (host, pull, { requester, requestedAgo, review, costUsd, durationMs, merged, approvedBy }) => {
    const at = now - requestedAgo;
    const request = host.addComment(pull.number, requester, commands.review, at);
    const requestId = request.id;
    host.addComment(pull.number, "bakul-bot", startedComment({ requestId, requester, sha: pull.headSha }), at + 4_000);
    const outcome = decide({ review, targetBranch: pull.targetBranch, config });
    host.addComment(
      pull.number,
      "bakul-bot",
      reviewComment({ requestId, requester, pull, sha: pull.headSha, review, outcome, commands, costUsd, durationMs }),
      at + 4_000 + durationMs,
    );
    if (merged) {
      const sha = `m${pull.headSha.slice(0, 6)}`;
      host.addComment(
        pull.number,
        "bakul-bot",
        statusComment({ requestId, state: "merged", sha, message: mergedMessage({ targetBranch: pull.targetBranch, sha, approvedBy }) }),
        at + 9_000 + durationMs,
      );
      host.setState(pull.number, "merged", at + 9_000 + durationMs);
    }
  };

  const rounding = github.addPull({
    number: 128, title: "Fix rounding of cart totals for zero-decimal currencies", author: "sari",
    sourceBranch: "fix/cart-rounding", targetBranch: "develop", headSha: "4f9c2e1a7b3d", createdAt: now - 50 * MINUTE,
  });
  record(github, rounding, { requester: "sari", requestedAgo: 42 * MINUTE, review: CLEAN_REVIEW, costUsd: 0.31, durationMs: 96_000, merged: true });

  const refunds = gitlab.addPull({
    number: 57, title: "Add refund endpoint", author: "bima",
    sourceBranch: "feat/refunds", targetBranch: "develop", headSha: "a81d07c5e2f4", createdAt: now - 40 * MINUTE,
  });
  record(gitlab, refunds, { requester: "bima", requestedAgo: 28 * MINUTE, review: BLOCKING_REVIEW, costUsd: 0.44, durationMs: 131_000 });

  const timeouts = github.addPull({
    number: 131, title: "Raise checkout timeout and bound retries", author: "sari",
    sourceBranch: "chore/checkout-timeouts", targetBranch: "main", headSha: "c03b9a6d1e58", createdAt: now - 20 * MINUTE,
  });
  record(github, timeouts, { requester: "sari", requestedAgo: 12 * MINUTE, review: PROTECTED_REVIEW, costUsd: 0.18, durationMs: 58_000 });

  // One request that is still waiting, so the demo shows a review happening live.
  const banner = github.addPull({
    number: 134, title: "Show free-shipping banner above the cart", author: "dewi",
    sourceBranch: "feat/shipping-banner", targetBranch: "develop", headSha: "7e25f4b90c1d", createdAt: now - 3 * MINUTE,
  });
  github.addComment(banner.number, "dewi", commands.review, now - 5_000);
}

export function createDemo() {
  const config = normalizeConfig({
    repos: [
      { host: "github", repo: "warung-dev/storefront" },
      { host: "gitlab", repo: "warung-dev/payments-api" },
    ],
    maintainers: ["bakul-bot"],
  });
  config.pollSeconds = 3;

  const members = ["sari", "bima", "dewi", "bakul-bot"];
  const hosts = config.repos.map((repo) => createMemoryHost({ kind: repo.host, repo: repo.repo, members }));
  seed(hosts, config, Date.now());

  const reviewer = createReviewer({
    config,
    hosts,
    log: { info() {}, error() {} },
    checkout: async ({ pull }) => ({ dir: "(demo)", headSha: pull.headSha, baseSha: "0000000", diff: "demo diff", diffTruncated: false, files: "", stat: "" }),
    review: async () => {
      await sleep(REVIEW_SECONDS * 1000);
      return { review: CLEAN_REVIEW, costUsd: 0.27, durationMs: REVIEW_SECONDS * 1000 };
    },
  });

  // In the demo, any pasted URL is accepted: it becomes a new pull request on the demo storefront.
  let nextNumber = 140;
  const requestReview = async (url) => {
    const [github] = hosts;
    const pull = github.addPull({
      number: nextNumber++, title: `Demo request for ${String(url).slice(0, 80)}`, author: "you",
      sourceBranch: "demo/your-branch", targetBranch: "develop", headSha: Math.random().toString(16).slice(2, 14).padEnd(12, "0"),
    });
    const comment = github.addComment(pull.number, "bakul-bot", config.commands.review);
    return { id: comment.id, url: comment.url, repo: github.repo, number: pull.number, ref: pull.ref };
  };

  return { config, hosts, reviewer: { ...reviewer, requestReview } };
}
