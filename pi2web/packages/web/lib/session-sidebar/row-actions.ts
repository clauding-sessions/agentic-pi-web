// A session row menu's entries (lib/session-sidebar/sidebar-actions.ts sessionMenuEntries()),
// each to what it does.
import type { SessionFamily } from "@/lib/sessions/session-family";
import { sessionDeepLink } from "@/lib/navigation/session-links";
import type { SessionMenuActionId } from "@/lib/session-sidebar/sidebar-actions";
import type { SessionInfo } from "@/lib/types";
import type { SessionRow } from "./types";

export interface SessionRowHandlers {
  /** "Insert into chat": the session joins the open composer as a chip. */
  insertIntoChat?: (session: SessionInfo) => void;
  setPinned: (family: SessionFamily, pinned: boolean) => void;
  startRename: (family: SessionFamily) => void;
  fork: (row: SessionRow) => Promise<void>;
  markRead: (family: SessionFamily, read: boolean) => void;
  archive: (family: SessionFamily) => void;
  restore: (family: SessionFamily) => void;
  requestDelete: (family: SessionFamily, shiftKey: boolean) => void;
}

// Open in new tab (the row menu's T): the row's session in a browser tab of
// its own, by the same link its title carries. This tab's selection, cwd and
// file tabs stay as they are, and nothing is asked of the server here: the
// new tab loads the session as a reload would. Synchronous inside the menu's
// click or key press, so the browser counts it as the user's and does not
// block it as a popup. Its return value says nothing: with noopener the
// browser returns null whether the tab opened or not.
function openFamilyInNewTab(family: SessionFamily): void {
  if (family.root.transient) return;
  window.open(sessionDeepLink(family.root.id), "_blank", "noopener,noreferrer");
}

export function runSessionAction(id: SessionMenuActionId, row: SessionRow, shiftKey: boolean, handlers: SessionRowHandlers): void {
  const { family } = row;
  switch (id) {
    case "open-new-tab": openFamilyInNewTab(family); break;
    case "insert-into-chat": handlers.insertIntoChat?.(family.root); break;
    case "pin": handlers.setPinned(family, true); break;
    case "unpin": handlers.setPinned(family, false); break;
    case "rename": handlers.startRename(family); break;
    case "fork": void handlers.fork(row); break;
    case "mark-read": handlers.markRead(family, true); break;
    case "mark-unread": handlers.markRead(family, false); break;
    case "archive": handlers.archive(family); break;
    case "unarchive": handlers.restore(family); break;
    case "delete": handlers.requestDelete(family, shiftKey); break;
  }
}
