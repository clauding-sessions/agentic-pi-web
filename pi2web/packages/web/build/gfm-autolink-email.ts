// mdast-util-gfm-autolink-literal (remark-gfm) ships an email regex that starts
// with a lookbehind, which Safari parses only from 16.4. A regex literal Safari
// cannot parse is a SyntaxError for the whole chunk, so iOS 16.2 showed a blank
// page (pi-web #753). Upstream declined to change it
// (syntax-tree/mdast-util-gfm-autolink-literal#10).
//
// This plugin builds the same regex at runtime instead and falls back to the one
// upstream shipped in 2.0.0 where lookbehind is missing. Both find the same
// emails: the lookbehind only skips start positions that `findEmail` rejects
// anyway, and `findAndReplace` retries a rejected match one character later.
import type { Plugin } from "vite";

const LOOKBEHIND_LITERAL = String.raw`/(?<=^|\s|\p{P}|\p{S})([-.\w+]+)@([-\w]+(?:\.[-\w]+)+)/gu`;
const LOOKBEHIND_SOURCE = LOOKBEHIND_LITERAL.slice(1, LOOKBEHIND_LITERAL.lastIndexOf("/"));
const FALLBACK_LITERAL = String.raw`/([-.\w+]+)@([-\w]+(?:\.[-\w]+)+)/g`;
const TARGET = /[\\/]mdast-util-gfm-autolink-literal[\\/]lib[\\/]index\.js$/;

export function rewriteGfmAutolinkEmailRegex(source: string): string {
  const index = source.indexOf(LOOKBEHIND_LITERAL);
  if (index === -1) {
    throw new Error(
      "mdast-util-gfm-autolink-literal no longer contains the email regex that " +
        "build/gfm-autolink-email.ts rewrites. Check whether its new code still " +
        "uses RegExp lookbehind (unparseable before Safari 16.4), then update or remove the plugin.",
    );
  }
  const expression =
    `(function () { try { return new RegExp(${JSON.stringify(LOOKBEHIND_SOURCE)}, "gu"); } ` +
    `catch (_) { return ${FALLBACK_LITERAL}; } })()`;
  return source.slice(0, index) + expression + source.slice(index + LOOKBEHIND_LITERAL.length);
}

export function gfmAutolinkEmail(): Plugin {
  return {
    name: "pi2web:gfm-autolink-email",
    enforce: "pre",
    transform(code, id) {
      if (!TARGET.test(id.split("?")[0] ?? id)) return null;
      return { code: rewriteGfmAutolinkEmailRegex(code), map: null };
    },
  };
}
