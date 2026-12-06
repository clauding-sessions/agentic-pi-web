// Uploads into the project: files or a folder picked with the explorer's buttons, or dropped onto
// it. A dropped folder is read first ("checking"), then the server is asked which files exist:
// Replace or Skip is asked in the toast, and dismissing it cancels. The result is reported there,
// its entries highlighted in the tree and offered as @ mentions.
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { useI18n } from "@/hooks/useI18n";
import { checkUpload, uploadFiles, type UploadConflictStrategy } from "@/lib/api/files";
import { errorMessage } from "@/lib/errors";
import { conflictQuestion, uploadSummary, type FileExplorerToast, type UploadPhase } from "@/lib/files/file-explorer";
import { getRelativeFilePath, joinFilePath } from "@/lib/files/file-paths";
import { fileUploadItems, MAX_UPLOAD_TOTAL_BYTES, pickedFolderItems, uploadTotalBytes, type CollectedUpload, type UploadItem } from "@/lib/files/file-upload";
import { formatImageBytes } from "@pi2web/shared/model-image-limits";
import type { FileTree } from "./useFileTree";

interface Options {
  cwd: string;
  tree: Pick<FileTree, "highlight" | "refresh">;
  notify: (toast: FileExplorerToast) => void;
  onAtMentions?: (entries: Array<{ path: string; isDir: boolean }>) => void;
  onUploadBusyChange?: (busy: boolean) => void;
}

interface Conflict {
  directory: string;
  items: UploadItem[];
  conflicts: string[];
  nonReplaceable: string[];
  notes: string[];
}

export function useFileUpload({ cwd, tree, notify, onAtMentions, onUploadBusyChange }: Options) {
  const { t } = useI18n();
  const { highlight, refresh } = tree;
  const [phase, setPhase] = useState<UploadPhase>("idle");
  const [progress, setProgress] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const busy = phase !== "idle";

  // A failure stays until dismissed; a plain success goes like Undo does (its entries stay
  // highlighted, each with Mention in its menu).
  const reportResult = useCallback((data: Parameters<typeof uploadSummary>[0], directory: string, notes: string[]) => {
    const { parts, added, failed } = uploadSummary(data, notes, t);
    const mention = added.length > 0 && onAtMentions ? [{
      id: "mention",
      label: t("files.mention"),
      onClick: () => onAtMentions(added.map((entry) => ({ ...entry, path: getRelativeFilePath(joinFilePath(directory, entry.path), cwd) }))),
    }] : [];
    if (parts.length > 0) notify({ message: parts.join(" · "), actions: mention, sticky: failed });
    if ((data.uploaded ?? []).length > 0) {
      highlight(added.map((entry) => joinFilePath(directory, entry.path)));
      refresh();
    }
  }, [cwd, highlight, notify, onAtMentions, refresh, t]);

  // Upload and conflict question call each other: the question's answers upload again.
  const uploadRef = useRef<(items: UploadItem[], strategy: UploadConflictStrategy, directory: string, notes: string[]) => Promise<void>>(async () => {});
  const askConflict = useCallback(({ directory, items, conflicts, nonReplaceable, notes }: Conflict) => {
    notify({
      message: conflictQuestion(conflicts, nonReplaceable, t),
      question: true,
      actions: [
        { id: "replace", label: t("files.replace"), onClick: () => void uploadRef.current(items, "overwrite", directory, notes) },
        { id: "skip", label: t("files.skipExisting"), onClick: () => void uploadRef.current(items, "skip", directory, notes) },
      ],
    });
  }, [notify, t]);

  const upload = useCallback(async (items: UploadItem[], strategy: UploadConflictStrategy, directory: string, notes: string[]) => {
    setProgress(0);
    setPhase("uploading");
    try {
      const { status, data } = await uploadFiles(directory, items, strategy, setProgress);
      if (status === 409 && data.conflicts?.length) {
        askConflict({ directory, items, conflicts: data.conflicts, nonReplaceable: data.nonReplaceable ?? [], notes });
        return;
      }
      if (status < 200 || status >= 300) throw new Error(data.error ?? `Upload failed (HTTP ${status})`);
      setProgress(100);
      reportResult(data, directory, notes);
    } catch (failure) {
      notify({ message: errorMessage(failure) });
    } finally {
      setPhase("idle");
    }
  }, [askConflict, notify, reportResult]);
  uploadRef.current = upload;

  /** Reads what is to be uploaded (`collect`), checks it, then uploads it into `directory`. */
  const prepareUpload = useCallback(async (collect: () => Promise<CollectedUpload>, directory: string) => {
    if (busy) return;
    highlight([]);
    setProgress(0);
    setPhase("checking");
    try {
      const { items, empty, failed } = await collect();
      const notes = [
        ...(empty.length > 0 ? [t("files.folderEmpty", { names: empty.join(", ") })] : []),
        ...failed.map((item) => `${item.name}: ${item.error}`),
      ];
      if (items.length === 0) {
        if (notes.length > 0) notify({ message: notes.join(" · ") });
        return;
      }
      const total = uploadTotalBytes(items);
      if (total > MAX_UPLOAD_TOTAL_BYTES) {
        notify({ message: t("files.uploadTooLarge", { size: formatImageBytes(total), limit: formatImageBytes(MAX_UPLOAD_TOTAL_BYTES) }), sticky: true });
        return;
      }
      const data = await checkUpload(directory, items.map((item) => item.path));
      if (data.conflicts?.length) {
        askConflict({ directory, items, conflicts: data.conflicts, nonReplaceable: data.nonReplaceable ?? [], notes });
        return;
      }
      await upload(items, "error", directory, notes);
    } catch (failure) {
      notify({ message: errorMessage(failure) });
    } finally {
      setPhase("idle");
    }
  }, [askConflict, busy, highlight, notify, t, upload]);

  /** The file inputs' change: the picked files, or one folder with its subfolders, into the project. */
  const onPicked = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    const folder = event.target === folderInputRef.current;
    event.target.value = "";
    if (files.length === 0) return;
    const items = folder ? pickedFolderItems(files) : fileUploadItems(files);
    // Every file of a chosen folder may be a dot entry: it is named as an empty folder.
    const empty = folder && items.length === 0 ? [files[0].webkitRelativePath.split("/")[0]] : [];
    void prepareUpload(async () => ({ items, empty, failed: [] }), cwd);
  }, [cwd, prepareUpload]);

  const openPicker = useCallback((kind: "files" | "folder") => {
    if (busy) return;
    (kind === "folder" ? folderInputRef : fileInputRef).current?.click();
  }, [busy]);

  useEffect(() => {
    onUploadBusyChange?.(busy);
  }, [onUploadBusyChange, busy]);
  useEffect(() => () => onUploadBusyChange?.(false), [onUploadBusyChange]);

  return { phase, progress, busy, prepareUpload, onPicked, openPicker, fileInputRef, folderInputRef };
}

export type FileUpload = ReturnType<typeof useFileUpload>;
