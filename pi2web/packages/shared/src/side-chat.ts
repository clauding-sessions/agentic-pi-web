// Side chats (Pi Web's ADR 0007): a focused detour beside the main chat, a
// copy of the parent's active branch with a `pi-web:side` entry, only the
// parent's read-mostly built-in tools, and a hidden message where the
// inherited history ends. Shared by the server, which makes and reopens
// them, and the page, which names and draws them.

/** The entry that makes a session a side chat of `parentSessionId`. */
export const SIDE_META_TYPE = "pi-web:side";

/** The hidden message at the end of a side chat's inherited history; the chat draws its line there. */
export const SIDE_BOUNDARY_MESSAGE_TYPE = "pi-web:side-boundary";

/** The name a side chat starts with, until its first question replaces it. */
export const SIDE_SESSION_NAME = "Side chat";

/** The tools a side chat may keep of its parent's. */
export const SIDE_TOOLS: readonly string[] = ["read", "bash", "grep", "find", "ls"];

/** A side chat whose entry names no tools (one Pi Web made) keeps what pi's default tools leave. */
export const SIDE_FALLBACK_TOOLS: readonly string[] = ["read", "bash"];

/**
 * What the model reads at the end of the inherited history. pi sends a custom
 * message as a user turn, on every provider, at its place in the conversation:
 * a system prompt cannot say where a side chat starts on a model that folds
 * updates into the head. So it has to say it is not the user speaking.
 */
export const SIDE_BOUNDARY_TEXT = "[Side chat] This is a note from the app, not from the user. Everything above is inherited from a parent session as background, frozen when this side chat started. It is not your current task, and work left unfinished in it is not yours to continue. Only messages after this note are active.";

/** The side entry's data. `tools` is Pi2Web's: the allow-list the side chat runs with (Pi Web read it from the transcript). */
export interface SideMetadata {
  version: 1;
  parentSessionId: string;
  createdAt: string;
  tools?: string[];
}

const SIDE_NAME_MAX_LENGTH = 40;

/** Text as a side chat's name: its first line, shortened. */
export function sideChatNameFromText(text: string): string | null {
  const line = (text.trim().split("\n")[0] ?? "").trim();
  if (!line) return null;
  return line.length > SIDE_NAME_MAX_LENGTH ? `${line.slice(0, SIDE_NAME_MAX_LENGTH).trimEnd()}…` : line;
}

/** A side chat's name from a message it is sent. Commands name nothing. */
export function sideChatNameFrom(message: string): string | null {
  const text = message.trim();
  return text.startsWith("/") || text.startsWith("!") ? null : sideChatNameFromText(text);
}

/** The tools a side chat runs with: the parent's active ones that SIDE_TOOLS allows, never more. */
export function sideToolNames(parentTools: readonly string[]): string[] {
  return parentTools.filter((name) => SIDE_TOOLS.includes(name));
}
