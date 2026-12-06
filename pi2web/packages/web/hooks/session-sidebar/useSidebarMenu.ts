// The sidebar's one popup menu (lib/session-sidebar/menu.ts): what opens it
// (a row's ⋯ or right-click, a group's or archive header's ⋯, the archive
// bar, the Upload key), its delete questions, and where focus goes after it.
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { familiesToArchive } from "@/lib/session-tree/archive";
import type { SidebarProject, SidebarRow } from "@/lib/session-tree/types";
import { activeMenuRowKey, ARCHIVE_OLDER_THAN_MS, type ArchiveDeleteScope, type SidebarMenuState } from "@/lib/session-sidebar/menu";
import type { SessionRow } from "@/lib/session-sidebar/types";
import { elementMenuAnchor, type SidebarMenuAnchor } from "@/lib/session-sidebar/sidebar-menu-placement";
import { dispatchSessionRowContextMenu } from "@/lib/session-sidebar/session-row-context-menu";
import type { LoadSessions } from "./useSessionList";
import type { SidebarTree } from "./useSidebarTree";

interface Options {
  /** Rows in a name field or a delete confirmation keep the browser's own menu. */
  renamingRootId: string | null;
  confirmDeleteRootId: string | null;
  loadSessions: LoadSessions;
  treeSelectionInput: SidebarTree["treeSelectionInput"];
  /** The tree in view: the main one's rows or the archive's. */
  visibleRows: SidebarRow[];
}

export function useSidebarMenu({ renamingRootId, confirmDeleteRootId, loadSessions, treeSelectionInput, visibleRows }: Options) {
  const [menu, setMenu] = useState<SidebarMenuState | null>(null);
  const contextMenuFocusRef = useRef<HTMLElement | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  const openRowMenu = useCallback((row: SessionRow, anchor: SidebarMenuAnchor, opener: HTMLElement | null) => {
    if (row.status.transient) return;
    setMenu({ kind: "row", row, anchor, opener });
  }, []);

  // Right-click: an extension listening for the downstream event (a pi-web
  // integration) claims the row first; only an unclaimed event opens the
  // built-in menu. A transient row has nothing to offer, so the browser's own
  // menu stays.
  const handleContextMenu = useCallback((row: SessionRow, event: ReactMouseEvent) => {
    const session = row.family.root;
    if (session.id === renamingRootId || session.id === confirmDeleteRootId) return;
    if (dispatchSessionRowContextMenu({
      id: session.id,
      path: session.path,
      cwd: session.cwd,
      name: session.name,
      clientX: event.clientX,
      clientY: event.clientY,
      refresh: () => { void loadSessions(); },
    })) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (session.transient) return;
    event.preventDefault();
    const rowElement = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    // The keyboard's context-menu key reports no pointer position.
    const anchor: SidebarMenuAnchor = event.clientX === 0 && event.clientY === 0 && rowElement
      ? elementMenuAnchor(rowElement, "start")
      : { kind: "point", x: event.clientX, y: event.clientY };
    // Focus goes back into the row it came from (the keyboard case). An
    // element elsewhere (the composer) is not made the menu's opener, whose
    // next click the menu would take as "close"; it gets focus back after.
    const active = document.activeElement;
    const inRow = active instanceof HTMLElement && rowElement !== null && rowElement.contains(active);
    contextMenuFocusRef.current = !inRow && active instanceof HTMLElement && active !== document.body ? active : null;
    openRowMenu(row, anchor, inRow ? active : null);
  }, [confirmDeleteRootId, loadSessions, openRowMenu, renamingRootId]);

  const handleGroupMenu = useCallback((project: SidebarProject, opener: HTMLElement) => {
    const olderCount = familiesToArchive(treeSelectionInput, project.key, ARCHIVE_OLDER_THAN_MS, Date.now()).length;
    setMenu({ kind: "group", project, olderCount, anchor: elementMenuAnchor(opener, "end"), opener });
  }, [treeSelectionInput]);

  // A project's "Delete all sessions…" (and the archive's deletes): the menu
  // turns into its question, focus on Cancel (the sheet's on a phone), so
  // Enter deletes nothing; Cancel goes back to the list. Delete closes the
  // menu and sends the families the question counts at that moment, running
  // ones kept (the server also keeps one that started since); toasts say how
  // it went. One run per project (or archive scope) at a time.
  const askProjectDelete = useCallback((projectKey: string, askDelete: boolean) => {
    setMenu((current) => (current?.kind === "group" && current.project.key === projectKey ? { ...current, askDelete } : current));
  }, []);

  const handleArchiveGroupMenu = useCallback((project: SidebarProject, opener: HTMLElement) => {
    setMenu({ kind: "archive-group", project, anchor: elementMenuAnchor(opener, "end"), opener });
  }, []);

  const openArchiveMenu = useCallback((opener: HTMLElement) => {
    setMenu((current) => (current?.kind === "archive" ? null : { kind: "archive", anchor: elementMenuAnchor(opener, "end"), opener }));
  }, []);

  const askArchiveDelete = useCallback((askDelete: ArchiveDeleteScope | undefined) => {
    setMenu((current) => {
      if (current?.kind === "archive") return { ...current, askDelete };
      if (current?.kind === "archive-group") return { ...current, askDelete: askDelete !== undefined };
      return current;
    });
  }, []);

  const toggleUploadMenu = (opener: HTMLElement) => {
    setMenu((current) => (current?.kind === "upload" ? null : { kind: "upload", anchor: elementMenuAnchor(opener, "end"), opener }));
  };

  // After a right-click menu, focus returns to where it was unless the chosen
  // action put it somewhere (a rename field, a delete confirmation).
  useEffect(() => {
    if (menu !== null) return;
    const previous = contextMenuFocusRef.current;
    contextMenuFocusRef.current = null;
    if (!previous?.isConnected) return;
    const active = document.activeElement;
    if (!active || active === document.body) previous.focus({ preventScroll: true });
  }, [menu]);

  // A row whose menu is open can leave the tree (archived or deleted in
  // another window): its menu goes with it.
  useEffect(() => {
    if (menu?.kind === "row" && !visibleRows.some((row) => row.key === menu.row.key)) setMenu(null);
    if (menu?.kind === "archive-group" && !visibleRows.some((row) => row.key === `archive:${menu.project.key}`)) setMenu(null);
  }, [menu, visibleRows]);

  // Rows are rebuilt on every refresh; the menu acts on the current one.
  const menuRow = menu?.kind === "row"
    ? (visibleRows.find((row): row is SessionRow => row.kind === "session" && row.key === menu.row.key) ?? menu.row)
    : null;

  return {
    menu,
    menuRow,
    activeMenuRowKey: activeMenuRowKey(menu),
    closeMenu,
    openRowMenu,
    handleContextMenu,
    handleGroupMenu,
    askProjectDelete,
    handleArchiveGroupMenu,
    openArchiveMenu,
    askArchiveDelete,
    toggleUploadMenu,
  };
}

export type SidebarMenuController = ReturnType<typeof useSidebarMenu>;
