// A session's title in the sidebar, the Debug panel and the Agents switcher.

import { skillExpansionToCommand } from "@pi2web/shared/slash-display";
import type { SessionInfo } from "../types";

/** How much of a title a row's delete confirmation quotes. */
const DELETE_TITLE_MAX = 22;
/** How much of a title the sidebar's toasts quote ("Archived “…”"). */
const TOAST_TITLE_MAX = 28;

/**
 * A session's display title: its stored name, else its first message (an
 * SDK-expanded <skill> block collapsed back to the /skill:name command the
 * user typed, as MessageView shows it), else its id.
 */
export function sessionRowTitle(session: Pick<SessionInfo, "name" | "firstMessage" | "id">): string {
  const displayFirstMessage = skillExpansionToCommand(session.firstMessage) ?? session.firstMessage;
  return session.name || displayFirstMessage.slice(0, 50) || session.id.slice(0, 12);
}

/** A title cut short for a row's delete confirmation. */
export function deleteConfirmTitle(title: string): string {
  return title.length > DELETE_TITLE_MAX ? `${title.slice(0, DELETE_TITLE_MAX)}…` : title;
}

/** A title cut short for a toast. */
export function toastTitle(title: string): string {
  return title.length > TOAST_TITLE_MAX ? `${title.slice(0, TOAST_TITLE_MAX)}…` : title;
}
