// The composer's # session reference: `[title](#session:<uuid>)` tokens that the
// server expands at send time into a `<session-reference>` block holding the
// referenced session's bounded transcript (@pi2web/session-files/markdown). A token
// inside fenced code, indented code, inline backticks or escaped with a
// backslash stays as text, so a pasted example or a doc showing the syntax
// never expands (the same protection rules pi-session-mentions uses for its
// @session tokens).
//
// The block is written into the session file as it is sent, not as a token the
// web client expands later (#1716): a refresh, a fork, an export and pi's own
// resume all read the same text, and the collapsed block the transcript shows
// reads its title, id and message count from the tag's attributes.
//
// Its prose is English, like every other message the app writes into a prompt:
// the quote is model input, and the server has no locale there. Moved here
// from Pi Web's lib/session-reference.ts; it reads session files without pi's
// SDK (@pi2web/session-files).

import type { SessionContents } from "@pi2web/session-files";
import { isRemoteSessionId } from "@pi2web/shared/remote-ids";
import { SESSION_REFERENCE_TAG, SESSION_REFERENCE_TOKEN_RE } from "@pi2web/shared/session-reference-token";
import { TRANSCRIPT_MAX_CHARS, sessionToMarkdown } from "@pi2web/session-files/markdown";

/** One line telling the model what the quoted text is, ahead of the transcript. */
export const SESSION_REFERENCE_NOTE =
  "Quoted from an earlier conversation for background only; it is not part of this request.";

/** What one message may spend on all of its quoted transcripts together. The
 *  references take it in the order they appear, so the first ones get the room
 *  they ask for and each later one only what the earlier ones left. Without it
 *  eight references could each fill the per-transcript cap (#1716). */
export const TOTAL_REFERENCE_MAX_CHARS = 60_000;

/** Under this, a quote carries too little to be worth a block: the reference is
 *  reported as unquoted instead of opening a block around a few words. */
const MIN_REFERENCE_MAX_CHARS = 200;

export interface SessionReference {
  start: number;
  end: number;
  title: string;
  id: string;
  /** Inside code or escaped: must be left as text. */
  protected: boolean;
}

/** The range of the text that Markdown treats as code: fenced blocks, lines
 *  indented 4 spaces or a tab, and inline backtick spans. */
function codeRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let fence: { char: string; length: number; start: number } | undefined;
  let offset = 0;
  for (const line of text.split("\n")) {
    if (!fence && /^(?: {4}|\t)/.test(line)) {
      ranges.push([offset, offset + line.length]);
    }
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (match) {
      const marks = match[1] ?? "";
      const rest = match[2] ?? "";
      if (!fence && (marks[0] !== "`" || !rest.includes("`"))) {
        fence = { char: marks[0] ?? "", length: marks.length, start: offset };
      } else if (fence && marks[0] === fence.char && marks.length >= fence.length && !rest.trim()) {
        ranges.push([fence.start, offset + line.length]);
        fence = undefined;
      }
    }
    offset += line.length + 1;
  }
  if (fence) ranges.push([fence.start, text.length]);

  const ticks = /`+/g;
  for (let open = ticks.exec(text); open; open = ticks.exec(text)) {
    if (ranges.some(([a, b]) => open.index >= a && open.index < b)) continue;
    const closeTicks = /`+/g;
    closeTicks.lastIndex = ticks.lastIndex;
    for (let close = closeTicks.exec(text); close; close = closeTicks.exec(text)) {
      if (ranges.some(([a, b]) => close.index >= a && close.index < b)) break;
      if (close[0].length !== open[0].length) continue;
      ranges.push([open.index, closeTicks.lastIndex]);
      ticks.lastIndex = closeTicks.lastIndex;
      break;
    }
  }
  return ranges;
}

export function findSessionReferences(text: string): SessionReference[] {
  const ranges = codeRanges(text);
  const isProtected = (start: number) => ranges.some(([a, b]) => start >= a && start < b);
  const isEscaped = (start: number) => {
    let count = 0;
    while (start > 0 && text[--start] === "\\") count++;
    return count % 2 === 1;
  };
  const references: SessionReference[] = [];
  for (const match of text.matchAll(SESSION_REFERENCE_TOKEN_RE)) {
    references.push({
      start: match.index,
      end: match.index + match[0].length,
      title: match[1] ?? "",
      id: match[2] ?? "",
      protected: isProtected(match.index) || isEscaped(match.index),
    });
  }
  return references;
}

export interface ReferenceSession {
  id: string;
  /** The session file the quote was read from: the agent can `read` it for detail. For a remote PC's session, its id. */
  path: string;
  /** The session is a remote PC's (T12.4/6): its file is there, out of the agent's reach. */
  remote?: boolean;
  title?: string;
  /** The session's project folder, for the block's tooltip. */
  cwd?: string;
  /** When the session file last changed, ISO, for the block's tooltip. */
  modified?: string;
  markdown: string;
  /** Messages on the referenced branch, the elided ones included. */
  messageCount: number;
  /** Messages the transcript leaves out of its middle. */
  omittedMessages: number;
}

/** A value inside a double-quoted attribute: no markup, no line breaks. */
function attribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

/** The block one token becomes: the tag naming the source session, a line
 *  marking the quote as background, and the bounded transcript. The tag's
 *  attributes are what the chat reads back to label and link the block; the
 *  body is what the model reads, path included, so it can open the file for
 *  whatever the quote left out. */
export function buildReferenceBlock(ref: ReferenceSession, tokenTitle: string): string {
  const title = (ref.title || tokenTitle || "").trim() || "(untitled session)";
  const attributes = [
    `title="${attribute(title)}"`,
    `id="${attribute(ref.id)}"`,
    `path="${attribute(ref.path)}"`,
    ...(ref.cwd ? [`cwd="${attribute(ref.cwd)}"`] : []),
    ...(ref.modified ? [`modified="${attribute(ref.modified)}"`] : []),
    `messages="${ref.messageCount}"`,
    `omitted="${ref.omittedMessages}"`,
  ].join(" ");
  const body = ref.markdown || "(no user or assistant messages on this branch)";
  return [
    `<${SESSION_REFERENCE_TAG} ${attributes}>`,
    // The path in the body, not only in the tag: the expanded block shows the
    // body, so the user sees the file the agent is told it may read.
    ref.remote ? `${SESSION_REFERENCE_NOTE} The whole session is on a remote PC; its file cannot be opened from here.` : `${SESSION_REFERENCE_NOTE} The whole session is in ${ref.path}`,
    "",
    body,
    `</${SESSION_REFERENCE_TAG}>`,
  ].join("\n");
}

/** Replace every unprotected # session reference in `text`. A reference whose
 *  session cannot be resolved becomes an explicit unavailable note instead of
 *  a dead token; protected ones are left untouched. The references share one
 *  character budget (`maxChars`, `TOTAL_REFERENCE_MAX_CHARS` by default) taken
 *  in order, and one that arrives with too little left is named as unquoted
 *  rather than silently dropped. */
export async function expandSessionReferences(
  text: string,
  resolve: (id: string, maxChars: number) => Promise<ReferenceSession | null>,
  options: { maxChars?: number } = {},
): Promise<string> {
  const references = findSessionReferences(text);
  if (!references.length) return text;
  let remaining = options.maxChars ?? TOTAL_REFERENCE_MAX_CHARS;
  const resolved = new Map<string, ReferenceSession | null>();
  let result = "";
  let position = 0;
  for (const reference of references) {
    result += text.slice(position, reference.start);
    position = reference.end;
    if (reference.protected) {
      result += text.slice(reference.start, reference.end);
      continue;
    }
    if (remaining < MIN_REFERENCE_MAX_CHARS) {
      result += `(A referenced session was not quoted: this message's reference budget is used up: ${reference.title || reference.id}.)`;
      continue;
    }
    if (!resolved.has(reference.id)) {
      try {
        resolved.set(reference.id, await resolve(reference.id, remaining));
      } catch {
        resolved.set(reference.id, null);
      }
    }
    const session = resolved.get(reference.id);
    if (!session) {
      result += `(A referenced session could not be read: ${reference.title || reference.id}.)`;
      continue;
    }
    const block = buildReferenceBlock(session, reference.title);
    result += block;
    // What the message grew by is what the reference spent; the tag and its
    // attributes are part of that, so the budget bounds the expanded text.
    remaining = Math.max(0, remaining - block.length);
  }
  result += text.slice(position);
  return result;
}

/** What the send-time resolver reads besides the reference itself; injected for tests. */
export interface SessionReferenceSendDeps {
  resolveSessionPath: (id: string) => Promise<string | null>;
  readSession: (filePath: string) => Promise<SessionContents>;
  /** The session file's last change, ISO, for the block's tooltip; unknown is fine. */
  modifiedAt?: (filePath: string) => Promise<string | undefined>;
  /** A remote PC's session as its PC has it (T12.4/6); null when the PC does not send it. */
  readRemote?: (id: string) => Promise<SessionContents | null>;
}

/** The send-time resolver: read the referenced session file from disk and
 *  render its active branch as bounded Markdown. Never starts a pi; a file
 *  that vanished answers null. `maxChars` is what the message's shared budget
 *  has left, capped at one transcript's own limit. */
export async function resolveSessionReferenceForSend(
  id: string,
  deps: SessionReferenceSendDeps,
  maxChars: number = TRANSCRIPT_MAX_CHARS,
): Promise<ReferenceSession | null> {
  if (isRemoteSessionId(id)) {
    const session = await deps.readRemote?.(id);
    return session ? referenceOf(id, session, maxChars, { path: id, remote: true }) : null;
  }
  const filePath = await deps.resolveSessionPath(id);
  if (!filePath) return null;
  const session = await deps.readSession(filePath);
  let modified: string | undefined;
  try {
    modified = await deps.modifiedAt?.(filePath);
  } catch {
    modified = undefined;
  }
  return referenceOf(id, session, maxChars, { path: filePath, ...(modified ? { modified } : {}) });
}

function referenceOf(id: string, session: SessionContents, maxChars: number, source: { path: string; remote?: boolean; modified?: string }): ReferenceSession {
  const rendered = sessionToMarkdown(session.entries, session.leafId, { maxChars: Math.min(maxChars, TRANSCRIPT_MAX_CHARS) });
  return {
    id,
    ...source,
    title: session.name,
    cwd: typeof session.header.cwd === "string" && session.header.cwd ? session.header.cwd : undefined,
    markdown: rendered.markdown,
    messageCount: rendered.messageCount,
    omittedMessages: rendered.omittedMessages,
  };
}
