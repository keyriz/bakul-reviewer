/**
 * A small markdown renderer for review comments. No dependencies and no innerHTML:
 * text is parsed into a tree (parseMarkdown) and then built as DOM nodes (renderMarkdown),
 * so comment content is never executed as HTML.
 *
 * Supported: headings, bold, italic, inline code, code blocks, links, bare URLs, ordered and
 * unordered lists (nesting allowed), block quotes, horizontal rules.
 */

const LIST_RE = /^(\s*)([-*•]|\d+[.)])\s+(.*)$/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const HR_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const FENCE_RE = /^\s*```/;
const QUOTE_RE = /^>\s?/;

// Alternative order matters: code first, then links, bare URLs, bold, italic.
const INLINE_RE = new RegExp(
  [
    "(`[^`\\n]+`)", // 1 code
    "\\[([^\\]\\n]+)\\]\\(([^)\\s]+)\\)", // 2 link text, 3 href
    "(https?:\\/\\/[^\\s<>]+)", // 4 bare URL
    "\\*\\*(?=\\S)(.+?)(?<=\\S)\\*\\*", // 5 bold
    "(?<![\\w*])\\*(?=[^\\s*])([^*\\n]+?)(?<=[^\\s*])\\*(?![\\w*])", // 6 italic *
    "(?<!\\w)_(?=\\S)([^_\\n]+?)(?<=\\S)_(?!\\w)", // 7 italic _ (leaves snake_case alone)
  ].join("|"),
  "g",
);

const isSafeHref = (href) => /^https?:\/\//i.test(href);

function pushText(out, text) {
  if (!text) return;
  const parts = text.split("\n");
  parts.forEach((part, index) => {
    if (index > 0) out.push({ type: "br" });
    if (!part) return;
    const previous = out.at(-1);
    if (previous?.type === "text") previous.text += part;
    else out.push({ type: "text", text: part });
  });
}

export function parseInline(source) {
  const out = [];
  const text = String(source ?? "");
  let last = 0;
  for (const match of text.matchAll(INLINE_RE)) {
    pushText(out, text.slice(last, match.index));
    last = match.index + match[0].length;
    const [whole, code, linkText, href, bareUrl, strong, emStar, emUnderscore] = match;

    if (code) {
      out.push({ type: "code", text: code.slice(1, -1) });
    } else if (linkText) {
      if (isSafeHref(href)) out.push({ type: "link", href, children: parseInline(linkText) });
      else pushText(out, whole);
    } else if (bareUrl) {
      // Punctuation at the end of a sentence is not part of the URL.
      const url = bareUrl.replace(/[.,;:!?)\]*'"]+$/, "");
      out.push({ type: "link", href: url, children: [{ type: "text", text: url }] });
      pushText(out, bareUrl.slice(url.length));
    } else if (strong) {
      out.push({ type: "strong", children: parseInline(strong) });
    } else {
      out.push({ type: "em", children: parseInline(emStar ?? emUnderscore) });
    }
  }
  pushText(out, text.slice(last));
  return out;
}

function buildList(items) {
  const base = items[0].indent;
  const list = { type: "list", ordered: items[0].ordered, items: [] };
  let index = 0;
  while (index < items.length) {
    const node = { inline: parseInline(items[index].text), children: [] };
    index += 1;
    const nested = [];
    while (index < items.length && items[index].indent > base) nested.push(items[index++]);
    if (nested.length > 0) node.children.push(buildList(nested));
    list.items.push(node);
  }
  return list;
}

const startsBlock = (line) =>
  HEADING_RE.test(line) || HR_RE.test(line) || FENCE_RE.test(line) || QUOTE_RE.test(line) || LIST_RE.test(line);

export function parseMarkdown(source) {
  const lines = String(source ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    if (FENCE_RE.test(line)) {
      const body = [];
      i += 1;
      while (i < lines.length && !FENCE_RE.test(lines[i])) body.push(lines[i++]);
      i += 1; // skip the closing fence, if any
      blocks.push({ type: "code", text: body.join("\n") });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length, inline: parseInline(heading[2].trim()) });
      i += 1;
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const body = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) body.push(lines[i++].replace(QUOTE_RE, ""));
      blocks.push({ type: "quote", inline: parseInline(body.join("\n")) });
      continue;
    }

    if (LIST_RE.test(line)) {
      const items = [];
      while (i < lines.length && lines[i].trim()) {
        const item = LIST_RE.exec(lines[i]);
        if (item) {
          items.push({ indent: item[1].length, ordered: /\d/.test(item[2]), text: item[3] });
        } else if (/^\s+\S/.test(lines[i])) {
          items.at(-1).text += "\n" + lines[i].trim(); // continuation line of the previous item
        } else {
          break;
        }
        i += 1;
      }
      blocks.push(buildList(items));
      continue;
    }

    const body = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i])) body.push(lines[i++]);
    blocks.push({ type: "paragraph", inline: parseInline(body.join("\n")) });
  }

  return blocks;
}

function renderInline(nodes, parent, doc) {
  for (const node of nodes) {
    if (node.type === "text") {
      parent.append(doc.createTextNode(node.text));
    } else if (node.type === "br") {
      parent.append(doc.createElement("br"));
    } else if (node.type === "code") {
      const code = doc.createElement("code");
      code.textContent = node.text;
      parent.append(code);
    } else if (node.type === "link") {
      const link = doc.createElement("a");
      link.href = node.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      renderInline(node.children, link, doc);
      parent.append(link);
    } else {
      const wrapper = doc.createElement(node.type === "strong" ? "strong" : "em");
      renderInline(node.children, wrapper, doc);
      parent.append(wrapper);
    }
  }
}

function renderBlock(block, doc) {
  if (block.type === "hr") return doc.createElement("hr");
  if (block.type === "code") {
    const pre = doc.createElement("pre");
    const code = doc.createElement("code");
    code.textContent = block.text;
    pre.append(code);
    return pre;
  }
  if (block.type === "list") {
    const list = doc.createElement(block.ordered ? "ol" : "ul");
    for (const item of block.items) {
      const li = doc.createElement("li");
      renderInline(item.inline, li, doc);
      for (const child of item.children) li.append(renderBlock(child, doc));
      list.append(li);
    }
    return list;
  }
  const tag =
    block.type === "heading" ? `h${Math.min(block.level + 1, 6)}` : block.type === "quote" ? "blockquote" : "p";
  const element = doc.createElement(tag);
  renderInline(block.inline, element, doc);
  return element;
}

/** Turn markdown text into a DocumentFragment that is safe to attach to the page. */
export function renderMarkdown(source, doc = document) {
  const fragment = doc.createDocumentFragment();
  for (const block of parseMarkdown(source)) fragment.append(renderBlock(block, doc));
  return fragment;
}
