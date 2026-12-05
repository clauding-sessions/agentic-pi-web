// The remark (Markdown syntax tree) plugins of every renderer: GFM, frontmatter, CJK-friendly emphasis, autolinks
// split at CJK punctuation, currency-safe inline math, Windows file links; and for user and custom messages, the
// typed line breaks and indents kept as pi's TUI shows them.

import type { Content, Link, Parent, Root } from "mdast";
import type { Options as ReactMarkdownOptions } from "react-markdown";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkCjkFriendly from "remark-cjk-friendly/parseOnly";
import remarkMath from "remark-math";
import type { Plugin } from "unified";
import type { Extension } from "micromark-util-types";

// Parse YAML frontmatter into a `yaml` node before the math/GFM plugins run, so
// the raw metadata never leaks into the rendered output (without it, the opening
// `---` becomes an <hr> and the closing `---` turns the YAML into a setext heading).
// singleTilde:false requires ~~double~~ tildes for strikethrough. A single `~`
// is the standard CJK numeric-range separator (e.g. "5~7U", "100~200倍"), and
// GFM's default single-tilde strikethrough silently mangled such ranges (#385).
const remarkGfmOptions = { singleTilde: false } as const;

// GFM autolink literals (`https://…`, `www.…`) stop only at whitespace, and the
// trailing-punctuation trim knows only ASCII punctuation, so a URL glued to CJK
// prose swallows that prose: `https://a.com，见这里` becomes one link whose href
// is `https://a.com，见这里`, and clicking it goes nowhere.
//
// This is upstream behaviour rather than a bug in remark-gfm: it follows GitHub,
// which also terminates autolinks only on ASCII punctuation (remarkjs/remark-gfm#83
// was closed as not planned for exactly that reason, pointing at
// github/cmark-gfm#377 — the open spec request to accept non-ASCII terminators).
// Until that lands, split the literal here. CJK punctuation is the sentence
// boundary in Chinese/Japanese, so the URL stays clickable and the prose stays
// prose. Ideographs are deliberately NOT boundaries, so a genuine CJK path such
// as `https://zh.wikipedia.org/wiki/中文条目` keeps working.
const cjkPunctuationPattern =
  /[\u3001\u3002\u3008-\u3011\u3014-\u301B\uFF01\uFF08\uFF09\uFF0C\uFF1A\uFF1B\uFF1F\u2018\u2019\u201C\u201D\u2013\u2014\u2026\u00B7\uFF5E\u301C]/;

/**
 * Split every GFM autolink literal at its first CJK punctuation mark, turning the
 * trailing prose back into a plain text node.
 *
 * `source` must be the markdown the tree was parsed from. An autolink literal's
 * raw source **is** its text, while a hand-written `[text](url)` link's raw source
 * is `[text](url)` — comparing the two is what leaves explicit links untouched
 * even when their text happens to equal their url.
 */
export function splitAutolinkLiteralsAtCjkPunctuation(tree: Root, source: string): void {
  const walk = (node: Root | Parent): void => {
    const children = node.children as Content[];
    for (let index = 0; index < children.length; index++) {
      const child = children[index];
      if (child.type === "link") splitAutolinkLiteral(children, index, child, source);
      const current = children[index];
      if ("children" in current && Array.isArray(current.children)) walk(current as Parent);
    }
  };
  walk(tree);
}

function splitAutolinkLiteral(
  siblings: Content[],
  index: number,
  node: Link,
  source: string,
): void {
  if (node.title != null || node.children.length !== 1) return;
  const textNode = node.children[0];
  if (textNode.type !== "text") return;

  const start = node.position?.start;
  const end = node.position?.end;
  if (start?.offset == null || end?.offset == null) return;
  if (source.slice(start.offset, end.offset) !== textNode.value) return;

  const text = textNode.value;
  const cut = text.search(cjkPunctuationPattern);
  // `cut === 0` means the literal itself starts with punctuation — not a URL.
  if (cut <= 0 || !node.url.endsWith(text)) return;

  const head = text.slice(0, cut);
  const boundary = { line: start.line, column: start.column + cut, offset: start.offset + cut };
  // The url carries a `http://` (www.) or `mailto:` prefix the text does not.
  node.url = node.url.slice(0, node.url.length - text.length) + head;
  textNode.value = head;
  node.position = { start, end: boundary };
  siblings.splice(index + 1, 0, {
    type: "text",
    value: text.slice(cut),
    position: { start: boundary, end },
  });
}

function remarkSplitAutolinkLiterals() {
  return (tree: Root, file: { value?: unknown }): void => {
    splitAutolinkLiteralsAtCjkPunctuation(tree, typeof file.value === "string" ? file.value : "");
  };
}

// Reject ambiguous single-dollar pairs during tokenization, before math can
// swallow Markdown emphasis or links. A price's next dollar ("$20 ... $6")
// cannot close math, nor can the space before a later formula ("$20 and $x$").
// Keep the upstream tokenizer/resolver for real math, code, escapes and $$.
const remarkCurrencySafeMath: Plugin = function () {
  remarkMath.call(this);
  const data = this.data() as { micromarkExtensions?: Extension[] };
  const extension = data.micromarkExtensions?.at(-1);
  const constructs = extension?.text?.[36];
  for (const construct of Array.isArray(constructs) ? constructs : constructs ? [constructs] : []) {
    if (construct.name !== "mathText") continue;
    const tokenize = construct.tokenize;
    construct.tokenize = function (effects, ok, nok) {
      const start = this.now();
      return tokenize.call(this, effects, (code) => {
        const source = this.sliceSerialize({ start, end: this.now() });
        if (source.startsWith("$") && !source.startsWith("$$")) {
          const content = source.slice(1, -1);
          const startsWithAmount = /^\s*[+-]?(?:\d|\.\d)/.test(content);
          const closesBeforeNumber = code !== null && code >= 48 && code <= 57;
          // Balanced padding ($ x + y $) remains supported, as does multiline
          // math. A one-sided space is prose, not an inline-math boundary.
          const mismatchedPadding = /^\s/.test(content) !== /\s$/.test(content);
          if (startsWithAmount && (closesBeforeNumber || mismatchedPadding)) return nok(code);
        }
        return ok(code);
      }, nok);
    };
  }
};

// Drive letters otherwise look like unknown URL schemes to the sanitizer.
// Rewrite only Markdown link destinations, before rehype and URL filtering.
function remarkWindowsFileLinks() {
  return (tree: Root): void => {
    const walk = (node: Root | Content): void => {
      if ((node.type === "link" || node.type === "definition") && /^\/?[A-Za-z]:\//.test(node.url)) {
        node.url = `file:///${node.url.replace(/^\//, "")}`;
      }
      if ("children" in node) node.children.forEach(walk);
    };
    walk(tree);
  };
}

export const markdownRemarkPlugins: ReactMarkdownOptions["remarkPlugins"] = [
  [remarkFrontmatter, ["yaml"]],
  [remarkGfm, remarkGfmOptions],
  remarkCjkFriendly,
  remarkSplitAutolinkLiterals,
  remarkCurrencySafeMath,
  remarkWindowsFileLinks,
];

// User messages keep every typed line break, as the TUI shows them (#680). The
// `.markdown-user-message p` pre-wrap rule only reaches paragraphs, so a soft
// break in a tight list item ("1. question\nA. option") or a heading collapsed
// into a space, and Chrome renders a lone `\r` as a space even under pre-wrap.
// Every line ending in text therefore becomes a <br>. It is a custom node that
// remark-rehype turns into a bare <br> through `data.hName`, not an mdast
// `break`: remark-rehype follows that <br> with a "\n" text node, which the
// pre-wrap rule renders as a second break, so hard breaks are swapped too. Code,
// inline code and math are other node types and keep their text.
interface MarkdownTreeNode {
  type: string;
  value?: string;
  children?: MarkdownTreeNode[];
  data?: { hName?: string };
  position?: { start: { line: number }; end: { line: number } };
}

const LINE_ENDING = /[ \t]*(?:\r\n|\r|\n)[ \t]*/;
// Containers whose children are blocks: an HTML block there becomes a paragraph.
const BLOCK_CONTAINER_TYPES = new Set(["root", "blockquote", "listItem", "footnoteDefinition"]);

function lineBreakNode(): MarkdownTreeNode {
  return { type: "lineBreak", data: { hName: "br" } };
}

// pi's TUI prints a user message's HTML as the characters typed (pi-tui's
// Markdown, `case "html"`), so a pasted `<TableOperator v-model="x" />` or
// `<textarea>` reads as written instead of being parsed by rehype-raw and
// stripped by the sanitizer (#1407). Runs before the line breaks are kept, so
// a multi-line tag breaks like any text.
function htmlAsText(parent: MarkdownTreeNode): void {
  if (!parent.children) return;
  const blockParent = BLOCK_CONTAINER_TYPES.has(parent.type);
  parent.children = parent.children.map((node) => {
    if (node.type !== "html") {
      htmlAsText(node);
      return node;
    }
    const text = { type: "text", value: node.value ?? "" };
    return blockParent ? { type: "paragraph", children: [text] } : text;
  });
}

function keepLineBreaks(parent: MarkdownTreeNode): void {
  if (!parent.children) return;
  parent.children = parent.children.flatMap((node) => {
    if (node.type === "break") return [lineBreakNode()];
    if (node.type !== "text" || !node.value) {
      keepLineBreaks(node);
      return [node];
    }
    return node.value.split(LINE_ENDING).flatMap((line, index) => [
      ...(index > 0 ? [lineBreakNode()] : []),
      ...(line ? [{ type: "text", value: line }] : []),
    ]);
  });
}

function remarkUserText() {
  return (tree: MarkdownTreeNode) => {
    htmlAsText(tree);
    keepLineBreaks(tree);
  };
}

// A custom message may be laid out for a terminal (a status box, aligned bars),
// and pi's TUI keeps a paragraph's line indents. The parser drops them from the
// text, so they come back from the source. Only a top-level paragraph: inside a
// list or a quote the source line's whitespace is part of the container's.
function restoreLineIndents(paragraph: MarkdownTreeNode, sourceLines: string[]): void {
  if (!paragraph.position) return;
  let lineIndex = paragraph.position.start.line - 1;
  const indentNode = (): MarkdownTreeNode[] => {
    const indent = /^[ \t]*/.exec(sourceLines[lineIndex] ?? "")?.[0];
    return indent ? [{ type: "text", value: indent }] : [];
  };
  const firstLineIndent = indentNode();
  const walk = (parent: MarkdownTreeNode) => {
    parent.children = parent.children?.flatMap((node) => {
      if (node.type === "lineBreak") {
        lineIndex += 1;
        return [node, ...indentNode()];
      }
      if (node.children) walk(node);
      // A code span or image may cross lines without a line break node.
      else if (node.position) lineIndex += node.position.end.line - node.position.start.line;
      return [node];
    });
  };
  walk(paragraph);
  paragraph.children = [...firstLineIndent, ...(paragraph.children ?? [])];
}

function remarkTextLayout() {
  return (tree: MarkdownTreeNode, file: { value: unknown }) => {
    htmlAsText(tree);
    keepLineBreaks(tree);
    const sourceLines = String(file.value).split(/\r\n|\r|\n/);
    for (const node of tree.children ?? []) {
      if (node.type === "paragraph") restoreLineIndents(node, sourceLines);
    }
  };
}

export const markdownUserRemarkPlugins: ReactMarkdownOptions["remarkPlugins"] = [
  ...(markdownRemarkPlugins ?? []),
  remarkUserText,
];
export const markdownTextLayoutRemarkPlugins: ReactMarkdownOptions["remarkPlugins"] = [
  ...(markdownRemarkPlugins ?? []),
  remarkTextLayout,
];
export const markdownPreviewRemarkPlugins: ReactMarkdownOptions["remarkPlugins"] = [
  [remarkFrontmatter, ["yaml"]],
  [remarkGfm, remarkGfmOptions],
  remarkCjkFriendly,
  remarkSplitAutolinkLiterals,
  remarkCurrencySafeMath,
  remarkWindowsFileLinks,
];
