/**
 * The shape of a review, and the parser that turns raw model output into it.
 *
 * Model output is untrusted text. It is accepted only if it parses and validates;
 * anything else throws, and the caller treats that as a failed review (never a merge).
 */

import { SEVERITIES } from "./config.js";

export class ReviewFormatError extends Error {}

const LEVELS = ["low", "medium", "high"];
const VERDICTS = ["approve", "request_changes"];
const MAX_FINDINGS = 60;

function text(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function normalizeFinding(raw, index) {
  if (!raw || typeof raw !== "object") throw new ReviewFormatError(`findings[${index}] is not an object.`);
  const severity = text(raw.severity, 20).toLowerCase();
  if (!SEVERITIES.includes(severity)) {
    throw new ReviewFormatError(`findings[${index}].severity "${severity}" is not one of ${SEVERITIES.join(", ")}.`);
  }
  const title = text(raw.title, 200);
  if (!title) throw new ReviewFormatError(`findings[${index}].title is missing.`);
  const line = Number.isInteger(raw.line) && raw.line > 0 ? raw.line : null;
  return {
    severity,
    category: text(raw.category, 40).toLowerCase() || "correctness",
    file: text(raw.file, 300) || null,
    line,
    title,
    detail: text(raw.detail, 2000),
    suggestion: text(raw.suggestion, 2000),
  };
}

/** Validate and tidy a parsed review object. Throws ReviewFormatError on anything unexpected. */
export function normalizeReview(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ReviewFormatError("The review is not a JSON object.");

  const verdict = text(raw.verdict, 30).toLowerCase();
  if (!VERDICTS.includes(verdict)) throw new ReviewFormatError(`verdict must be one of ${VERDICTS.join(", ")}.`);

  const summary = text(raw.summary, 3000);
  if (!summary) throw new ReviewFormatError("summary is missing.");

  if (!Array.isArray(raw.findings)) throw new ReviewFormatError("findings must be a list.");
  if (raw.findings.length > MAX_FINDINGS) throw new ReviewFormatError(`More than ${MAX_FINDINGS} findings.`);
  const findings = raw.findings.map(normalizeFinding);
  findings.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));

  const level = (value, name) => {
    const normalized = text(value, 10).toLowerCase();
    if (!LEVELS.includes(normalized)) throw new ReviewFormatError(`${name} must be one of ${LEVELS.join(", ")}.`);
    return normalized;
  };
  const list = (value) => (Array.isArray(value) ? value.map((item) => text(item, 500)).filter(Boolean).slice(0, 20) : []);

  return {
    verdict,
    summary,
    findings,
    risk: level(raw.risk, "risk"),
    blastRadius: level(raw.blastRadius, "blastRadius"),
    verified: list(raw.verified),
    notVerified: list(raw.notVerified),
  };
}

/**
 * Pull the review out of the model's final message: the last ```json fenced block, or the
 * whole message if it is bare JSON.
 */
export function parseReviewOutput(output) {
  const source = String(output ?? "");
  const blocks = [...source.matchAll(/```json\s*\n([\s\S]*?)\n\s*```/g)];
  const candidate = blocks.length > 0 ? blocks.at(-1)[1] : source.trim();
  let parsed;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    throw new ReviewFormatError("The review did not end with a valid JSON block.");
  }
  return normalizeReview(parsed);
}
