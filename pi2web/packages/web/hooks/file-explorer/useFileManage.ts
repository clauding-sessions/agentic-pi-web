// The explorer's create / rename / move / delete, shared with every row through FileManageContext:
// the row whose menu is open, the row being named, the entry being dragged. A move or rename can
// be undone from its notice; a deleted entry closes its tabs.
import { createContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { createFolder, deleteFileEntry, moveFileEntry } from "@/lib/api/files";
import { errorMessage } from "@/lib/errors";
import { canMoveInto, type FileExplorerToast, type FileNode } from "@/lib/files/file-explorer";
import { getFileDirectory, getFileName, getRelativeFilePath, joinFilePath } from "@/lib/files/file-paths";
import type { SidebarMenuAnchor } from "@/lib/session-sidebar/sidebar-menu-placement";
import type { DropZone } from "./useExplorerDrop";
import type { FileTree } from "./useFileTree";

/** What every row may do to its entry. */
export interface FileManageApi {
  /** The row whose menu is open. */
  menuPath: string | null;
  /** A row's ⋯ (beside the button) or right-click (at the pointer); the shared sidebar menu. */
  openMenu: (node: FileNode, anchor: SidebarMenuAnchor, opener: HTMLElement | null) => void;
  /** Phone layout: ⋯ always shown and bigger, the menu a bottom sheet, no quick Mention. */
  mobile: boolean;
  renamingPath: string | null;
  creatingIn: string | null;
  startRename: (path: string) => void;
  startCreateFolder: (directory: string) => void;
  cancelEdit: () => void;
  submitRename: (node: FileNode, name: string) => void;
  submitCreateFolder: (directory: string, name: string) => void;
  draggingPath: string | null;
  startDrag: (path: string) => void;
  endDrag: () => void;
  /** Whether the dragged row may land in `directory` (not its own folder, not inside itself). */
  canDropInto: (directory: string) => boolean;
  moveInto: (directory: string) => void;
}

export const FileManageContext = createContext<FileManageApi | null>(null);

/** The row whose menu is open; `askDelete` swaps its items for the question. */
export interface FileMenu {
  node: FileNode;
  anchor: SidebarMenuAnchor;
  opener: HTMLElement | null;
  askDelete?: boolean;
}

interface Options {
  cwd: string;
  mobile: boolean;
  tree: Pick<FileTree, "toggleExpanded" | "remapExpanded" | "refresh">;
  dropZone: Pick<DropZone, "reset">;
  notify: (toast: FileExplorerToast) => void;
  onEntryMoved?: (from: string, to: string) => void;
  onEntryDeleted?: (path: string) => void;
}

export function useFileManage({ cwd, mobile, tree, dropZone, notify, onEntryMoved, onEntryDeleted }: Options) {
  const { t } = useI18n();
  const { toggleExpanded, remapExpanded, refresh } = tree;
  const resetDropZone = dropZone.reset;
  const [menu, setMenu] = useState<FileMenu | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [creatingIn, setCreatingIn] = useState<string | null>(null);
  const [draggingPath, setDraggingPath] = useState<string | null>(null);
  const menuPath = menu?.node.fullPath ?? null;

  // Another project: nothing of this one stays open.
  useEffect(() => {
    setRenamingPath(null);
    setCreatingIn(null);
    setMenu(null);
  }, [cwd]);

  // Paths stay the explorer's own (lexical) ones: the server answers with real paths, which
  // differ under a linked cwd (`/tmp` → `/private/tmp`).
  const moveRef = useRef<(from: string, directory: string, name: string, renamed: boolean, undo?: boolean) => Promise<void>>(async () => {});
  const move = useCallback(async (from: string, directory: string, name: string, renamed: boolean, undo = false) => {
    const to = joinFilePath(directory, name);
    try {
      await moveFileEntry(from, directory, name);
      remapExpanded(from, to);
      onEntryMoved?.(from, to);
      refresh();
      if (undo) return;
      notify({
        message: renamed
          ? t("files.renamedTo", { name })
          : t("files.movedTo", { name, directory: getRelativeFilePath(directory, cwd) || getFileName(cwd) || cwd }),
        actions: [{
          id: "undo",
          label: t("files.undo"),
          onClick: () => void moveRef.current(to, getFileDirectory(from), getFileName(from), renamed, true),
        }],
      });
    } catch (failure) {
      notify({ message: errorMessage(failure) });
    }
  }, [cwd, notify, onEntryMoved, refresh, remapExpanded, t]);
  moveRef.current = move;

  const deleteNode = useCallback((node: FileNode) => {
    deleteFileEntry(node.fullPath)
      .then(() => {
        onEntryDeleted?.(node.fullPath);
        refresh();
        notify({ message: t("files.deletedEntry", { name: node.name }) });
      })
      .catch((failure) => notify({ message: errorMessage(failure) }));
  }, [notify, onEntryDeleted, refresh, t]);

  const startRename = useCallback((path: string) => { setCreatingIn(null); setRenamingPath(path); }, []);
  /** Opens `directory` and names a new folder at the top of its entries. */
  const startCreateFolder = useCallback((directory: string) => {
    if (directory !== cwd) toggleExpanded(directory, true);
    setRenamingPath(null);
    setCreatingIn(directory);
  }, [cwd, toggleExpanded]);

  const api = useMemo<FileManageApi>(() => ({
    menuPath,
    openMenu: (node, anchor, opener) => setMenu({ node, anchor, opener }),
    mobile,
    renamingPath,
    creatingIn,
    startRename,
    startCreateFolder: (directory) => { setRenamingPath(null); setCreatingIn(directory); },
    cancelEdit: () => { setRenamingPath(null); setCreatingIn(null); },
    submitRename: (node, name) => {
      setRenamingPath(null);
      void move(node.fullPath, getFileDirectory(node.fullPath), name, true);
    },
    submitCreateFolder: (directory, name) => {
      setCreatingIn(null);
      createFolder(directory, name)
        .then(() => {
          if (directory !== cwd) toggleExpanded(directory, true);
          refresh();
        })
        .catch((failure) => notify({ message: errorMessage(failure) }));
    },
    draggingPath,
    startDrag: (path) => { setMenu(null); setDraggingPath(path); },
    endDrag: () => {
      setDraggingPath(null);
      resetDropZone();
    },
    canDropInto: (directory) => canMoveInto(draggingPath, directory),
    moveInto: (directory) => {
      const from = draggingPath;
      setDraggingPath(null);
      resetDropZone();
      if (from) void move(from, directory, getFileName(from), false);
    },
  }), [creatingIn, cwd, draggingPath, menuPath, mobile, move, notify, refresh, renamingPath, resetDropZone, startRename, toggleExpanded]);

  return {
    api,
    menu,
    closeMenu: useCallback(() => setMenu(null), []),
    /** The open menu shows the delete question instead of its items, or its items again. */
    askDelete: useCallback((ask: boolean) => setMenu((current) => (current ? { ...current, askDelete: ask } : current)), []),
    deleteNode,
    startRename,
    startCreateFolder,
  };
}

export type FileManage = ReturnType<typeof useFileManage>;
