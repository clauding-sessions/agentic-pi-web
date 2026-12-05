// The rehype (HTML tree) plugins of every renderer: raw HTML through the sanitizer, fragment links that match the
// sanitizer's prefixed ids, bare `app.ts:42` links kept, display math's LaTeX for Copy, heading anchors, KaTeX.

import type { Element as HastElement, Root as HastRoot, RootContent as HastContent } from "hast";
import type { Options as ReactMarkdownOptions } from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { appLinkSchemes, BARE_FILE_LINE_HREF } from "./links.ts";

// The anti-clobber prefix the sanitizer puts in front of every `id` in
// rendered content, so untrusted Markdown cannot shadow the page's own
// elements. The fragment-link fix below must use the identical value, so the
// schema that produces the prefixed ids pins the same constant.
const markdownClobberPrefix = defaultSchema.clobberPrefix ?? "user-content-";

const markdownSanitizeSchema = {
  ...defaultSchema,
  clobberPrefix: markdownClobberPrefix,
  attributes: {
    ...defaultSchema.attributes,
    code: [["className", /^language-./, "math-inline", "math-display"]],
  },
  protocols: {
    ...defaultSchema.protocols,
    href: [...(defaultSchema.protocols?.href ?? []), "file", ...appLinkSchemes],
  },
  strip: [...(defaultSchema.strip || []), "iframe", "object", "style", "form"],
};

interface SanitizedNode {
  type?: string;
  properties?: Record<string, unknown>;
  children?: SanitizedNode[];
}

/**
 * GitHub rewrites both sides of a content anchor. cmark-gfm prefixes rendered
 * `id`s with `user-content-` (anti-clobber) and rewrites same-document fragment
 * links to match, so a hand-written pair like `<a id="toc"></a>` with
 * `[ToC](#toc)` still lands after rendering. `rehype-sanitize` copies only the
 * `id` half of that — `defaultSchema`'s `clobber` + `clobberPrefix` — which on
 * its own breaks every in-document anchor pair: the element gains the prefix
 * and the link pointing at it does not.
 *
 * This plugin runs after sanitizing and prefixes fragment links exactly as
 * unconditionally as sanitizing prefixes ids, so an id and an href that matched
 * before sanitizing still match afterwards. Footnote references need it for the
 * same reason: `mdast-util-to-hast` generates both their sides already prefixed
 * and sanitizing prefixes the id once more, so an unprefixed href would strand
 * the footnote link behind the doubled prefix.
 *
 * Links to page elements keep being unreachable from Markdown — that is the
 * clobber protection doing its job, not this plugin. A bare `#` has no fragment
 * to pair and stays as written.
 */
function rehypeMatchClobberedIds(): (tree: unknown) => void {
  return (tree: unknown): void => {
    const visit = (node: SanitizedNode): void => {
      if (!node || typeof node !== "object") return;
      const properties = node.properties;
      const href = properties?.href;
      if (properties && node.type === "element" && typeof href === "string" && href.startsWith("#") && href.length > 1) {
        properties.href = `#${markdownClobberPrefix}${href.slice(1)}`;
      }
      for (const child of node.children ?? []) visit(child);
    };
    visit(tree as SanitizedNode);
  };
}

// rehype-sanitize reads `app.ts:42` as the unknown scheme `app.ts:` and drops
// the href before the URL filter, which alone knows whether the renderer opens
// local files. The bare form goes through the sanitizer behind an allowed
// `file:` prefix and comes back right after it; only hrefs that are the bare
// form are restored, so the prefix cannot unwrap anything else.
const BARE_FILE_LINE_PROTECTED = "file:bare-file-line:";

function rewriteHrefs(rewrite: (href: string) => string): () => (tree: unknown) => void {
  return () => (tree: unknown): void => {
    const visit = (node: SanitizedNode): void => {
      if (!node || typeof node !== "object") return;
      const properties = node.properties;
      const href = properties?.href;
      if (properties && node.type === "element" && typeof href === "string") properties.href = rewrite(href);
      for (const child of node.children ?? []) visit(child);
    };
    visit(tree as SanitizedNode);
  };
}

const rehypeProtectBareFileLinks = rewriteHrefs((href) => (
  BARE_FILE_LINE_HREF.test(href) ? BARE_FILE_LINE_PROTECTED + href : href
));

const rehypeRestoreBareFileLinks = rewriteHrefs((href) => {
  const bare = href.startsWith(BARE_FILE_LINE_PROTECTED) ? href.slice(BARE_FILE_LINE_PROTECTED.length) : "";
  return BARE_FILE_LINE_HREF.test(bare) ? bare : href;
});

const markdownSanitizePlugins: NonNullable<ReactMarkdownOptions["rehypePlugins"]> = [
  rehypeProtectBareFileLinks,
  [rehypeSanitize, markdownSanitizeSchema],
  rehypeRestoreBareFileLinks,
];

function hastText(node: HastContent): string {
  return node.type === "text" ? node.value : node.type === "element" ? node.children.map(hastText).join("") : "";
}

/**
 * Display math (`$$…$$`, a ```math fence: `<pre><code class="language-math">`)
 * goes into a `<div data-math-source>` holding its LaTeX, which MarkdownBody
 * gives a Copy button (#1380). KaTeX then renders the formula inside the div;
 * its glyphs are no source to copy. Runs after sanitizing, so the attribute is
 * never one a user's own HTML could carry (the schema drops `data-*`), and
 * inline math (no `<pre>`) stays as it is.
 */
function rehypeDisplayMathSource() {
  return (tree: HastRoot): void => {
    const visit = (parent: HastRoot | HastElement): void => {
      parent.children = parent.children.map((child) => {
        if (child.type !== "element") return child;
        const code = child.tagName === "pre" && child.children.length === 1 ? child.children[0] : null;
        const classes = code?.type === "element" && code.tagName === "code" ? code.properties.className : null;
        if (Array.isArray(classes) && classes.includes("language-math")) {
          return {
            type: "element",
            tagName: "div",
            properties: { className: ["markdown-math-display"], dataMathSource: hastText(child).replace(/\n$/, "") },
            children: [child],
          };
        }
        visit(child);
        return child;
      });
    };
    visit(tree);
  };
}

export const markdownRehypePlugins: ReactMarkdownOptions["rehypePlugins"] = [
  rehypeRaw,
  ...markdownSanitizePlugins,
  rehypeMatchClobberedIds,
  rehypeDisplayMathSource,
  [rehypeKatex, { throwOnError: false, strict: false }],
];

/** GitHub's heading slugs for `#fragment` links, as a data attribute: two rendered documents never share an id. */
function markdownHeadingAnchors() {
  return (tree: HastRoot) => {
    const seen = new Map<string, number>();
    const visit = (node: HastRoot | HastElement) => node.children.forEach((child) => {
      if (child.type !== "element") return;
      if (/^h[1-6]$/.test(child.tagName)) {
        const base = hastText(child).toLowerCase().replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, "").replace(/ /g, "-");
        // As github-slugger numbers repeats: "a", "a", "a-1" become a, a-1, a-1-1.
        let slug = base;
        while (seen.has(slug)) {
          const count = (seen.get(base) ?? 0) + 1;
          seen.set(base, count);
          slug = `${base}-${count}`;
        }
        seen.set(slug, 0);
        child.properties.dataHeadingAnchor = slug;
      }
      visit(child);
    });
    visit(tree);
  };
}

// A document whose `#fragment` links lead to its headings (Settings › Skills).
// Anchors come before KaTeX, which writes each formula's text twice.
export const markdownDocumentRehypePlugins: ReactMarkdownOptions["rehypePlugins"] = [
  rehypeRaw,
  ...markdownSanitizePlugins,
  markdownHeadingAnchors,
  rehypeDisplayMathSource,
  [rehypeKatex, { throwOnError: false, strict: false }],
];

export const markdownPreviewRehypePlugins: ReactMarkdownOptions["rehypePlugins"] = [
  rehypeRaw,
  ...markdownSanitizePlugins,
  rehypeMatchClobberedIds,
  [rehypeKatex, { throwOnError: false, strict: false }],
];
