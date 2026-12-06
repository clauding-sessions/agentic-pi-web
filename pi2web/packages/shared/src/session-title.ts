// The text side of a session's automatic title (from Pi Web's session-title, MIT, Copyright (c) 2026 agegr),
// shared by the server and the bridge (a remote PC names its sessions, T12.8/1): what the title model
// is asked, and how its answer becomes a title.
import { isRecord } from "./is-record.ts";

export const TITLE_SYSTEM_PROMPT = "You name chat sessions from a transcript. Reply with the title only.";
const MAX_TITLE_LENGTH = 80;
/** The first message is enough to name a session: what the user asked for. */
const USER_CHARS = 800;
const IMAGE_PLACEHOLDER = "[image]";
// C0 and C1 controls and the Unicode line and paragraph separators.
// eslint-disable-next-line no-control-regex -- control characters are what is matched
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

const TITLE_PROMPT = `Create a concise title for this session based on the conversation above.

Requirements:
- Match the primary language used by the user.
- Describe the user's concrete goal or the outcome, not the act of chatting.
- Use 4-12 words for space-separated languages, or 8-24 characters for CJK text when practical.
- Do not call any tools.
- Return only the title as plain text, with no quotes, label, markdown, or explanation.`;

/** A user message's text, with images as a placeholder; "" when it has neither. */
export function messageText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  let images = 0;
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block.type === "image") images += 1;
  }
  const text = parts.join("\n").trim();
  if (images === 0) return text;
  const marker = images === 1 ? IMAGE_PLACEHOLDER : `${IMAGE_PLACEHOLDER} ×${images}`;
  return text ? `${text}\n${marker}` : marker;
}

function clip(text: string, max: number): string {
  const characters = Array.from(text);
  return characters.length <= max ? text : `${characters.slice(0, max).join("")}…`;
}

/** What the title model reads: the first message, bounded, and the instructions. */
export function titleInput(firstMessage: string): string {
  return `User: ${clip(firstMessage, USER_CHARS)}\n\n${TITLE_PROMPT}`;
}

function stripWrappingQuotes(value: string): string {
  const pairs: [string, string][] = [
    ['"', '"'],
    ["'", "'"],
    ["`", "`"],
    ["“", "”"],
    ["„", "“"],
    ["「", "」"],
    ["『", "』"],
  ];
  for (const [start, end] of pairs) {
    if (value.startsWith(start) && value.endsWith(end) && value.length > start.length + end.length) {
      return value.slice(start.length, -end.length).trim();
    }
  }
  return value;
}

/** The title in a model's answer: one line, no label, quotes or final period, at most 80 characters; undefined when there is none. */
export function parseGeneratedTitle(raw: string): string | undefined {
  let value = raw.trim();
  const fenced = /^```(?:[^\s`]*[ \t]*\r?\n|json|text)?\s*([\s\S]*?)\s*```$/i.exec(value);
  if (fenced) value = (fenced[1] ?? "").trim();
  if (value.startsWith("{")) {
    try {
      const parsed = JSON.parse(value) as { title?: unknown };
      if (typeof parsed.title === "string") value = parsed.title.trim();
    } catch {
      // Not JSON after all: read as text.
    }
  }
  value = value.split(/\r?\n/, 1)[0] ?? "";
  value = value.replace(/^(?:session\s+title|title|titel|标题)\s*[:：-]\s*/i, "");
  value = stripWrappingQuotes(value).replace(/\s+/g, " ").trim();
  value = value.replace(/[。.!]+$/u, "").trim();
  // Control characters never reach a name (it is shown in one line).
  value = value.replace(CONTROL_CHARACTERS, "");
  if (!/[\p{L}\p{N}]/u.test(value)) return undefined;
  const characters = Array.from(value);
  return characters.length > MAX_TITLE_LENGTH ? characters.slice(0, MAX_TITLE_LENGTH).join("").trim() : value;
}

/** The title text in pi's JSON events: the last assistant message's text; undefined after an error. */
export function answerText(events: readonly Record<string, unknown>[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event?.type !== "message_end" || !isRecord(event.message) || event.message.role !== "assistant") continue;
    const message = event.message;
    if (message.stopReason === "error" || message.stopReason === "aborted") return undefined;
    if (!Array.isArray(message.content)) return undefined;
    return message.content
      .filter((b): b is { type: "text"; text: string } => isRecord(b) && b.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("\n");
  }
  return undefined;
}
