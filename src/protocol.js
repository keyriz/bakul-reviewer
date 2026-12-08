/**
 * The wire protocol between requesters, the reviewer, and the dashboard.
 *
 * There is no database. Every state change is a comment on the pull request:
 * requesters write commands (`/bakulreview`), and the reviewer answers with comments that
 * carry a hidden marker (`<!-- bakul:{...} -->`). Reading the comments back rebuilds the
 * full history, so the git host is the single source of truth.
 */

export const PROTOCOL_VERSION = 1;

export const DEFAULT_COMMANDS = Object.freeze({
  review: "/bakulreview",
  approve: "/bakulapprove",
});

const MARKER_RE = /<!--\s*bakul:(\{[\s\S]*?\})\s*-->/;
const MARKER_RE_GLOBAL = new RegExp(MARKER_RE.source, "g");

/**
 * Serialize marker data into an HTML comment. `<`, `>` and `-` runs are escaped so that
 * nothing inside the JSON can close the HTML comment early or smuggle markup into it.
 */
export function encodeMarker(data) {
  const json = JSON.stringify({ v: PROTOCOL_VERSION, ...data })
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/--/g, "-\\u002d");
  return `<!-- bakul:${json} -->`;
}

/**
 * Read the marker from a comment body. Returns null when there is none or it is malformed.
 * The reviewer always appends its marker at the very end, so when a body contains several
 * marker-shaped strings only the last one counts.
 */
export function decodeMarker(body) {
  const match = [...(body ?? "").matchAll(MARKER_RE_GLOBAL)].at(-1);
  if (!match) return null;
  try {
    const data = JSON.parse(match[1]);
    if (!data || typeof data !== "object" || data.v !== PROTOCOL_VERSION || typeof data.type !== "string") {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

/** The human-readable part of a comment, without the hidden marker. */
export function stripMarker(body) {
  return (body ?? "").replace(MARKER_RE_GLOBAL, "").trim();
}

/**
 * Recognize a command comment. The command must be the first word of the first line, so a
 * command quoted in the middle of a sentence does not trigger anything. The rest of the
 * comment is kept as a free-text note for the reviewer.
 */
export function parseCommand(body, commands = DEFAULT_COMMANDS) {
  const text = (body ?? "").trim();
  if (!text) return null;
  const firstBreak = text.search(/\r?\n/);
  const firstLine = (firstBreak === -1 ? text : text.slice(0, firstBreak)).trim();
  const [word, ...restOfLine] = firstLine.split(/\s+/);

  for (const [name, command] of Object.entries(commands)) {
    if (word.toLowerCase() !== command.toLowerCase()) continue;
    const remainder = firstBreak === -1 ? "" : text.slice(firstBreak).trim();
    const note = [restOfLine.join(" "), remainder].filter(Boolean).join("\n").trim();
    return { name, note };
  }
  return null;
}
