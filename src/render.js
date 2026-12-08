/**
 * The comments the reviewer writes on a pull request. Each one is plain markdown for humans
 * plus a hidden marker for the dashboard (see protocol.js).
 */

import { SEVERITIES } from "./config.js";
import { encodeMarker } from "./protocol.js";

const short = (sha) => String(sha ?? "").slice(0, 7);
const title = (word) => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * Model-written text ends up in a public comment. Break `@mentions` so a prompt-injected
 * review cannot ping people, and keep marker syntax out of the visible part.
 */
export function safeText(text) {
  return String(text ?? "")
    .replace(/@(?=[\w-])/g, "@​") // zero-width space
    .replace(/<!--/g, "&lt;!--");
}

/** Text for an inline code span: safe, on one line, and unable to close the span early. */
const code = (text) => "`" + safeText(text).replace(/[`\r\n]/g, " ") + "`";

export function formatDuration(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function countsLine(counts) {
  return SEVERITIES.map((severity) => `${counts[severity] ?? 0} ${severity}`).join(" · ");
}

export function startedComment({ requestId, requester, sha }) {
  return [
    `👀 **Review started** for \`${short(sha)}\`, requested by @${requester}.`,
    "",
    encodeMarker({ type: "started", request: requestId, sha }),
  ].join("\n");
}

function findingBlock(finding, index) {
  const where = finding.file ? ` — ${code(finding.file + (finding.line ? `:${finding.line}` : ""))}` : "";
  const lines = [`${index + 1}. **[${title(finding.severity)} · ${safeText(finding.category)}] ${safeText(finding.title)}**${where}`];
  if (finding.detail) lines.push(`   ${safeText(finding.detail).replace(/\n/g, "\n   ")}`);
  if (finding.suggestion) lines.push(`   _Suggestion:_ ${safeText(finding.suggestion).replace(/\n/g, "\n   ")}`);
  return lines.join("\n");
}

function bulletSection(heading, items) {
  if (items.length === 0) return [];
  return ["", `**${heading}**`, ...items.map((item) => `- ${safeText(item)}`)];
}

function decisionLine({ decision, reasons, targetBranch, commands }) {
  if (decision === "merge") return `✅ **Decision:** merging into ${code(targetBranch)}.`;
  if (decision === "await_approval") {
    return `⏸️ **Decision:** waiting for a maintainer. ${reasons.join(" ")} A maintainer can comment \`${commands.approve}\` to merge this exact commit.`;
  }
  return `⛔ **Decision:** not merged. ${reasons.join(" ")} Push a fix, then comment \`${commands.review}\` again.`;
}

export function reviewComment({ requestId, requester, pull, sha, review, outcome, commands, costUsd, durationMs }) {
  const { decision, reasons, counts } = outcome;
  const headline = decision === "block" ? "## 🔴 Changes requested" : "## 🟢 LGTM: no blocking findings";
  const meta = [`${code(pull.sourceBranch)} → ${code(pull.targetBranch)}`,`commit \`${short(sha)}\``, `requested by @${requester}`];
  const footer = ["Reviewed by bakul-reviewer"];
  if (typeof durationMs === "number") footer.push(formatDuration(durationMs));
  if (typeof costUsd === "number") footer.push(`~$${costUsd.toFixed(2)}`);

  const lines = [
    headline,
    meta.join(" · "),
    "",
    safeText(review.summary),
    "",
    `**Findings:** ${countsLine(counts)}`,
    `**Risk:** ${review.risk} · **Blast radius:** ${review.blastRadius}`,
  ];
  if (review.findings.length > 0) lines.push("", "### Findings", "", ...review.findings.map(findingBlock));
  lines.push(...bulletSection("Verified", review.verified));
  lines.push(...bulletSection("Not verified", review.notVerified));
  lines.push(
    "",
    "---",
    decisionLine({ decision, reasons, targetBranch: pull.targetBranch, commands }),
    "",
    `_${footer.join(" · ")}_`,
    "",
    encodeMarker({ type: "review", request: requestId, sha, decision, counts, cost: costUsd ?? null }),
  );
  return lines.join("\n");
}

export function statusComment({ requestId, state, message, sha = null }) {
  return [message, "", encodeMarker({ type: "status", request: requestId, state, sha })].join("\n");
}

export const mergedMessage = ({ targetBranch, sha, approvedBy }) =>
  `✅ **Merged** into \`${targetBranch}\`${sha ? ` at \`${short(sha)}\`` : ""}${approvedBy ? `, approved by @${approvedBy}` : ""}.`;

export const mergeFailedMessage = ({ reason, commands }) =>
  `⚠️ **Merge failed:** ${safeText(reason)} Nothing was merged. Fix it, then comment \`${commands.review}\` again.`;

export const reviewFailedMessage = ({ reason, commands }) =>
  `⚠️ **Review failed:** ${safeText(reason)} Nothing was merged. Comment \`${commands.review}\` to try again.`;

export const deniedMessage = ({ requester }) =>
  `🚫 @${requester} is not allowed to request reviews in this repository. Ask a maintainer to add you.`;

export function deployComment({ requestId, ok, targetBranch, exitCode }) {
  const message = ok
    ? `🚀 **Deploy finished** for \`${targetBranch}\`.`
    : `⚠️ **Deploy command failed** for \`${targetBranch}\` (exit code ${exitCode}). The merge itself succeeded. Check the reviewer logs.`;
  return [message, "", encodeMarker({ type: "deploy", request: requestId, state: ok ? "ok" : "failed" })].join("\n");
}
