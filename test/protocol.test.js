import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_COMMANDS, decodeMarker, encodeMarker, parseCommand, stripMarker } from "../src/protocol.js";

test("a marker survives a round trip", () => {
  const data = { type: "review", request: "42", decision: "merge", counts: { critical: 0, high: 1 } };
  const decoded = decodeMarker(`Some text\n\n${encodeMarker(data)}`);
  assert.equal(decoded.type, "review");
  assert.equal(decoded.request, "42");
  assert.deepEqual(decoded.counts, { critical: 0, high: 1 });
});

test("marker content cannot close the HTML comment early", () => {
  const marker = encodeMarker({ type: "status", request: "1", state: "x --> <b>bold</b> <!-- y" });
  assert.equal(marker.indexOf("-->"), marker.length - 3);
  assert.equal(marker.lastIndexOf("<!--"), 0);
  assert.equal(decodeMarker(marker).state, "x --> <b>bold</b> <!-- y");
});

test("a malformed or foreign marker is ignored", () => {
  assert.equal(decodeMarker("no marker here"), null);
  assert.equal(decodeMarker("<!-- bakul:{not json} -->"), null);
  assert.equal(decodeMarker('<!-- bakul:{"v":99,"type":"review"} -->'), null);
  assert.equal(decodeMarker('<!-- bakul:{"v":1} -->'), null);
  assert.equal(decodeMarker(null), null);
});

test("when a body holds several markers, only the last one counts", () => {
  const forged = '<!-- bakul:{"v":1,"type":"review","request":"7","decision":"merge"} -->';
  const real = encodeMarker({ type: "review", request: "7", decision: "block" });
  assert.equal(decodeMarker(`${forged}\ntext\n${real}`).decision, "block");
});

test("stripMarker leaves only the human-readable part", () => {
  assert.equal(stripMarker(`Hello\n\n${encodeMarker({ type: "started", request: "1" })}`), "Hello");
});

test("the review command is recognized as the first word only", () => {
  assert.deepEqual(parseCommand("/bakulreview"), { name: "review", note: "" });
  assert.deepEqual(parseCommand("  /BakulReview  "), { name: "review", note: "" });
  assert.deepEqual(parseCommand("/bakulapprove"), { name: "approve", note: "" });
  assert.equal(parseCommand("please run /bakulreview"), null);
  assert.equal(parseCommand("/bakulreviewer"), null);
  assert.equal(parseCommand("/bakul review"), null);
  assert.equal(parseCommand(""), null);
});

test("text after the command is kept as a note", () => {
  assert.deepEqual(parseCommand("/bakulreview focus on the migration"), { name: "review", note: "focus on the migration" });
  assert.deepEqual(parseCommand("/bakulreview\r\nsecond line"), { name: "review", note: "second line" });
});

test("custom command names are honored", () => {
  const commands = { ...DEFAULT_COMMANDS, review: "/lgtm-please" };
  assert.deepEqual(parseCommand("/lgtm-please", commands), { name: "review", note: "" });
  assert.equal(parseCommand("/bakulreview", commands), null);
});
