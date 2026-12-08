/**
 * The merge policy: turns a review into a decision. Pure functions, no I/O.
 *
 * The model's own verdict is advisory. What decides is the list of findings and their
 * severities, checked against `merge.blockOn`. A review can therefore never talk its way
 * into a merge while reporting a blocking finding, and anything unexpected fails closed.
 */

import { SEVERITIES } from "./config.js";

/** Match a branch name against patterns. `*` is a wildcard, so "release/*" covers "release/1.2". */
export function isProtected(branch, patterns) {
  return patterns.some((pattern) => {
    const source = pattern
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    return new RegExp(`^${source}$`).test(branch);
  });
}

export function countFindings(findings) {
  const counts = Object.fromEntries(SEVERITIES.map((severity) => [severity, 0]));
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
}

/**
 * Decide what happens after a review.
 *   "block"            changes requested, nothing is merged
 *   "merge"            clean and the target branch may be merged automatically
 *   "await_approval"   clean, but a maintainer must approve the merge first
 */
export function decide({ review, targetBranch, config }) {
  const counts = countFindings(review.findings);
  const blocking = config.merge.blockOn.filter((severity) => counts[severity] > 0);
  const reasons = [];

  if (blocking.length > 0) {
    reasons.push(`Blocking findings: ${blocking.map((s) => `${counts[s]} ${s}`).join(", ")}.`);
  }
  // A "request changes" verdict is honored too, unless it is fully explained by findings of a
  // severity the maintainer chose not to block on. An objection with no graded finding behind
  // it blocks: when the review is inconsistent, fail closed.
  const toleratedSeverity = SEVERITIES.some((s) => counts[s] > 0 && !config.merge.blockOn.includes(s) && s !== "low" && s !== "nit");
  if (review.verdict !== "approve" && blocking.length === 0 && !toleratedSeverity) {
    reasons.push("The reviewer did not approve the change.");
  }
  if (reasons.length > 0) return { decision: "block", reasons, counts };

  if (!config.merge.auto) {
    return { decision: "await_approval", reasons: ["Automatic merging is turned off."], counts };
  }
  if (isProtected(targetBranch, config.protectedBranches)) {
    return { decision: "await_approval", reasons: [`\`${targetBranch}\` is a protected branch.`], counts };
  }
  return { decision: "merge", reasons: [], counts };
}

/** Who may ask for a review. `member` is whatever the git host says about the comment author. */
export function mayRequest({ login, isMember, config, botLogin = null }) {
  // The reviewer account is the maintainer's own dashboard and CLI: it may always ask.
  if (botLogin && login.toLowerCase() === botLogin.toLowerCase()) return true;
  if (config.requesters === "anyone") return true;
  if (config.requesters === "members") return Boolean(isMember);
  return config.requesters.includes(login.toLowerCase());
}

/** Who may approve a merge into a protected branch: listed maintainers, or the reviewer account itself. */
export function mayApprove({ login, botLogin, config }) {
  const name = login.toLowerCase();
  if (config.maintainers.length === 0) return name === botLogin.toLowerCase();
  return config.maintainers.includes(name);
}
