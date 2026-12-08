import assert from "node:assert/strict";
import { test } from "node:test";

import { parseInline, parseMarkdown } from "../public/markdown.js";

const text = (value) => ({ type: "text", text: value });

test("inline: bold, code and plain text", () => {
  assert.deepEqual(parseInline("**The problem:** in `Path` handling"), [
    { type: "strong", children: [text("The problem:")] },
    text(" in "),
    { type: "code", text: "Path" },
    text(" handling"),
  ]);
});

test("inline: code inside bold, and code content is left alone", () => {
  assert.deepEqual(parseInline("**fix(seo): `@id`/`url`**"), [
    { type: "strong", children: [text("fix(seo): "), { type: "code", text: "@id" }, text("/"), { type: "code", text: "url" }] },
  ]);
  assert.deepEqual(parseInline("`**not bold**`"), [{ type: "code", text: "**not bold**" }]);
});

test("inline: markdown links and bare URLs, without trailing punctuation", () => {
  const url = "https://gitlab.com/a/b/-/merge_requests/18#note_1";
  assert.deepEqual(parseInline(`posted ([#note_1](${url})).`), [
    text("posted ("),
    { type: "link", href: url, children: [text("#note_1")] },
    text(")."),
  ]);
  assert.deepEqual(parseInline("see https://github.com/a/b."), [
    text("see "),
    { type: "link", href: "https://github.com/a/b", children: [text("https://github.com/a/b")] },
    text("."),
  ]);
});

test("inline: dangerous hrefs never become links", () => {
  assert.deepEqual(parseInline("[click](javascript:alert(1))"), [text("[click](javascript:alert(1))")]);
  assert.deepEqual(parseInline("[x](data:text/html,abc)"), [text("[x](data:text/html,abc)")]);
});

test("inline: emphasis, but snake_case and loose asterisks are left alone", () => {
  assert.deepEqual(parseInline("this is *emphasis* and _emphasis_"), [
    text("this is "),
    { type: "em", children: [text("emphasis")] },
    text(" and "),
    { type: "em", children: [text("emphasis")] },
  ]);
  assert.deepEqual(parseInline("merge_requests_total and 2 * 3 * 4"), [text("merge_requests_total and 2 * 3 * 4")]);
});

test("inline: HTML stays text, and a newline becomes a line break", () => {
  assert.deepEqual(parseInline("<img src=x onerror=alert(1)>\nsecond line"), [
    text("<img src=x onerror=alert(1)>"),
    { type: "br" },
    text("second line"),
  ]);
});

test("blocks: heading, paragraph, rule, quote and code block", () => {
  const blocks = parseMarkdown("## Summary\n\nLine one\nline two\n\n---\n\n> a note\n\n```\nnpm run build\n**as is**\n```");
  assert.deepEqual(blocks.map((b) => b.type), ["heading", "paragraph", "hr", "quote", "code"]);
  assert.equal(blocks[0].level, 2);
  assert.deepEqual(blocks[1].inline, [text("Line one"), { type: "br" }, text("line two")]);
  assert.equal(blocks[4].text, "npm run build\n**as is**");
});

test("blocks: nested lists like the ones in a review comment", () => {
  const [intro, list] = parseMarkdown(["**Findings**", "", "- **Checked:**", "  - sub one", "  - sub two", "- **Tests:** pass"].join("\n"));
  assert.equal(intro.type, "paragraph");
  assert.equal(list.type, "list");
  assert.equal(list.ordered, false);
  assert.equal(list.items.length, 2);
  assert.equal(list.items[0].children[0].items.length, 2);
  assert.deepEqual(list.items[0].children[0].items[1].inline, [text("sub two")]);
  assert.equal(list.items[1].children.length, 0);
});

test("blocks: ordered lists, continuation lines, and bold at line start is not a list", () => {
  const [ordered] = parseMarkdown("1. one\n   more of one\n2. two");
  assert.equal(ordered.ordered, true);
  assert.equal(ordered.items.length, 2);
  assert.deepEqual(ordered.items[0].inline, [text("one"), { type: "br" }, text("more of one")]);

  const [paragraph] = parseMarkdown("**Note** important");
  assert.equal(paragraph.type, "paragraph");
});

test("blocks: empty or non-string input does not throw", () => {
  assert.deepEqual(parseMarkdown(""), []);
  assert.deepEqual(parseMarkdown(null), []);
  assert.deepEqual(parseMarkdown("```\nunclosed block"), [{ type: "code", text: "unclosed block" }]);
});
