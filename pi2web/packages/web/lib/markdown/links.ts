// Links in rendered Markdown: which URLs survive (desktop-app schemes, `file:`, a bare `app.ts:42`), which leave
// the page, and the in-document jump of a `#fragment` click.

import { defaultUrlTransform } from "react-markdown";


// Link schemes of desktop apps that open a note, a file or a meeting (#1108).
// A fixed list, not "any scheme but javascript:": the text comes from the model
// and from repository files, and OS handlers such as ms-msdt: or search-ms:
// have been exploited through a clicked link.
export const appLinkSchemes = [
  "obsidian", "logseq", "notion",
  "vscode", "vscode-insiders", "cursor", "zed", "jetbrains",
  "zoommtg", "zoomus", "msteams", "slack",
];
const appLinkPattern = new RegExp(`^(?:${appLinkSchemes.join("|")}):`, "i");

/**
 * react-markdown's URL filter, plus links to the apps above. A URL it refuses
 * leaves no attribute, as the sanitizer's refusals do: react-markdown's own
 * filter writes `href=""`, a link to Pi Web itself that the chat opens in a
 * new tab.
 */
export function markdownAppUrlTransform(value: string): string | undefined {
  if (appLinkPattern.test(value)) return value;
  const safe = defaultUrlTransform(value);
  return safe || !value ? safe : undefined;
}

// A bare file name with a line suffix (`app.ts:42`): isBareFileLineHref() in
// lib/markdown/file-links.ts, repeated because lib/markdown/ imports nothing outside it
// (its tests load it without a bundler).
export const BARE_FILE_LINE_HREF = /^[^\s/:?#]+\.[a-zA-Z0-9]+:\d+(?:[:-]\d+)?(?:[?#]|$)/;

/**
 * Also keeps `file:` links and a bare file name with a line suffix
 * (`app.ts:42`, which reads as a scheme), for renderers that open local files
 * in the app. The sanitizer lets the bare form through to this filter
 * (`rehypeProtectBareFileLinks`).
 */
export function markdownUrlTransform(value: string): string | undefined {
  return /^file:/i.test(value) || BARE_FILE_LINE_HREF.test(value) ? value : markdownAppUrlTransform(value);
}

/** A link that leaves the page: it names a scheme or another host. */
export function isExternalMarkdownHref(href: string | undefined): boolean {
  return Boolean(href && /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href));
}

/**
 * An image on another server (`https:`, `http:`, `//host/…`): the page's CSP
 * loads no image from elsewhere (S4), so it shows as a link that opens the
 * image in a new tab, where a click asks for it and the app's page sends
 * nothing. The host names it when the image has no text.
 */
export interface RemoteImage {
  href: string;
  host: string;
}

export function remoteImage(src: string | undefined): RemoteImage | undefined {
  if (!src || !/^(?:https?:)?\/\//i.test(src)) return undefined;
  try {
    const url = new URL(src, "https://pi2web.invalid");
    return url.protocol === "https:" || url.protocol === "http:" ? { href: url.href, host: url.host } : undefined;
  } catch {
    return undefined;
  }
}

interface MarkdownFragmentClick {
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  currentTarget: Pick<Element, "getAttribute" | "closest">;
  preventDefault(): void;
}

/**
 * A click on a `#fragment` link in rendered Markdown: brings the element it
 * names into view within the same rendered document (the closest
 * `.markdown-body`), as the Skills reader does with its headings. The browser's
 * own jump searches the whole page, where every chat message with a footnote
 * has its own `user-content-user-content-fn-1` and the file preview sits beside
 * the chat, so it could land in another message; it would also put the
 * fragment in the app's URL as a history entry. Modified clicks stay the
 * browser's.
 */
export function jumpToMarkdownFragment(event: MarkdownFragmentClick): void {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const href = event.currentTarget.getAttribute("href");
  if (!href?.startsWith("#")) return;
  event.preventDefault();
  let id = href.slice(1);
  if (!id) return;
  try {
    id = decodeURIComponent(id);
  } catch {
    // A malformed escape is matched as written.
  }
  const name = CSS.escape(id);
  event.currentTarget.closest(".markdown-body")
    ?.querySelector(`[id="${name}"], a[name="${name}"]`)
    ?.scrollIntoView({ block: "start" });
}
