// Drops onto the explorer: files from the desktop upload into the folder under the pointer (the
// project's, below the rows), and a dragged row moves there. The rows report the folder they
// cover; the panel takes what falls past them.
import { useCallback, useRef, useState, type DragEvent } from "react";
import { droppedItems } from "@/hooks/useDragDrop";
import { FILE_ENTRY_DRAG_MIME } from "@/lib/files/file-entry-drag";
import { collectDroppedItems, type DroppedItem } from "@/lib/files/file-upload";
import type { FileManageApi } from "./useFileManage";
import type { FileUpload } from "./useFileUpload";

/** Whether something is dragged over the explorer, and the folder it would land in. */
export function useDropZone() {
  const [active, setActive] = useState(false);
  const [targetPath, setTargetPath] = useState<string | null>(null);
  // dragenter and dragleave come in pairs for every element crossed.
  const depthRef = useRef(0);
  const reset = useCallback(() => {
    depthRef.current = 0;
    setActive(false);
    setTargetPath(null);
  }, []);
  /** A row reports the folder it would take the drop into, or null (the project's). */
  const setTarget = useCallback((path: string | null) => setTargetPath((previous) => (previous === path ? previous : path)), []);
  return { active, setActive, targetPath, setTarget, depthRef, reset };
}

export type DropZone = ReturnType<typeof useDropZone>;

interface Options {
  cwd: string;
  zone: DropZone;
  manage: FileManageApi;
  prepareUpload: FileUpload["prepareUpload"];
}

export function useExplorerDrop({ cwd, zone, manage, prepareUpload }: Options) {
  const { setActive, targetPath, setTarget, depthRef, reset } = zone;
  const { draggingPath } = manage;
  const movingRow = (event: DragEvent) => draggingPath !== null && event.dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME);

  /** Files dropped onto `directory`; a dropped folder's entries were taken during the drop and are read now. */
  const dropFiles = useCallback((directory: string, items: DroppedItem[]) => {
    reset();
    if (items.length === 0) return;
    void prepareUpload(() => collectDroppedItems(items), directory);
  }, [prepareUpload, reset]);

  const onDragEnter = (event: DragEvent) => {
    if (!movingRow(event) && !event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    depthRef.current += 1;
    setActive(true);
  };

  // Folder rows stop dragover, so this runs only over the panel's background: the project folder.
  const onDragOver = (event: DragEvent) => {
    if (movingRow(event)) {
      setTarget(null);
      if (!manage.canDropInto(cwd)) {
        event.dataTransfer.dropEffect = "none";
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      return;
    }
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setTarget(null);
  };

  const onDragLeave = () => {
    if (depthRef.current <= 0) return;
    depthRef.current -= 1;
    if (depthRef.current === 0) reset();
  };

  const onDrop = (event: DragEvent) => {
    if (movingRow(event)) {
      event.preventDefault();
      const target = targetPath ?? cwd;
      if (manage.canDropInto(target)) manage.moveInto(target);
      else manage.endDrag();
      return;
    }
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    dropFiles(targetPath ?? cwd, droppedItems(event.dataTransfer));
  };

  return { onDragEnter, onDragOver, onDragLeave, onDrop, dropFiles };
}
