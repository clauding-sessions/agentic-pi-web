// Files dropped onto the chat, or picked with the composer's attach button: images attach to the
// prompt; other files and folders are uploaded into the working directory (never replacing a file
// already there) and come back as @mentions (a folder as `@folder/`). A dragged session row quotes
// the session; a dragged file-tree row inserts its mention.
import { useCallback, type RefObject } from "react";
import type { AgentSessionController } from "@/hooks/useAgentSession";
import { useDragDrop } from "@/hooks/useDragDrop";
import { useI18n } from "@/hooks/useI18n";
import { uploadFiles } from "@/lib/api/files";
import { errorMessage } from "@/lib/errors";
import { collectDroppedItems, dropMentionText, MAX_UPLOAD_TOTAL_BYTES, splitDroppedItems, summarizeNames, uploadTotalBytes, type DroppedItem } from "@/lib/files/file-upload";
import type { SessionReferenceTarget } from "@/lib/chat-input/session-reference-target";
import { formatImageBytes } from "@pi2web/shared/model-image-limits";

/** What a drop hands to the composer. */
export interface DropComposer {
  addImages(images: File[]): void;
  insertText(text: string): void;
  addSessionReference(session: SessionReferenceTarget): void;
}

interface Options {
  /** Where uploads go; null: nothing is uploaded. */
  cwd: string | null | undefined;
  chatInputRef: RefObject<DropComposer | null> | undefined;
  addNotice: AgentSessionController["addNotice"];
  onFilesUploaded?: () => void;
}

export function useChatDrop({ cwd, chatInputRef, addNotice, onFilesUploaded }: Options) {
  const { t } = useI18n();

  const uploadDroppedItems = useCallback(async (dropped: DroppedItem[]) => {
    if (!cwd) {
      addNotice({ type: "warning", message: t("chat.dropNeedsCwd") });
      return;
    }
    const names = (list: string[]) => summarizeNames(list, (count) => t("files.moreNames", { count }));
    try {
      const { items, empty, failed } = await collectDroppedItems(dropped);
      if (failed.length > 0) {
        addNotice({ type: "error", message: t("chat.dropFailed", { message: names(failed.map((item) => `${item.name}: ${item.error}`)) }) });
      }
      if (empty.length > 0) addNotice({ type: "warning", message: t("files.folderEmpty", { names: empty.join(", ") }) });
      if (items.length === 0) return;
      const total = uploadTotalBytes(items);
      if (total > MAX_UPLOAD_TOTAL_BYTES) {
        addNotice({ type: "error", message: t("files.uploadTooLarge", { size: formatImageBytes(total), limit: formatImageBytes(MAX_UPLOAD_TOTAL_BYTES) }) });
        return;
      }
      const { status, data } = await uploadFiles(cwd, items, "skip");
      if (status !== 200 && status !== 207) throw new Error(data.error ?? `HTTP ${status}`);
      const uploaded = data.uploaded ?? [];
      const skipped = data.skipped ?? [];
      const mentions = dropMentionText(items, [...uploaded, ...skipped]);
      if (mentions) chatInputRef?.current?.insertText(mentions);
      if (uploaded.length > 0) {
        addNotice({ type: "success", message: t("chat.dropUploaded", { count: uploaded.length }) });
        onFilesUploaded?.();
      }
      if (skipped.length > 0) {
        addNotice({ type: "warning", message: t("chat.dropAlreadyExists", { names: names(skipped) }) });
      }
      const errors = data.errors ?? [];
      if (errors.length > 0) {
        addNotice({ type: "error", message: t("chat.dropFailed", { message: names(errors.map((failure) => `${failure.name}: ${failure.error}`)) }) });
      }
    } catch (uploadError) {
      addNotice({ type: "error", message: t("chat.dropFailed", { message: errorMessage(uploadError) }) });
    }
  }, [addNotice, chatInputRef, cwd, onFilesUploaded, t]);

  const onDrop = useCallback((items: DroppedItem[], session?: SessionReferenceTarget, mention?: string) => {
    // A dragged session row quotes it: it joins the composer as a chip and its token is written
    // when the message is sent (#1716).
    if (session) {
      chatInputRef?.current?.addSessionReference(session);
      return;
    }
    // A dragged explorer row: its @ mention, as the row's Mention button inserts it.
    if (mention) {
      chatInputRef?.current?.insertText(mention);
      return;
    }
    const { images, uploads } = splitDroppedItems(items);
    if (images.length > 0) chatInputRef?.current?.addImages(images);
    if (uploads.length > 0) void uploadDroppedItems(uploads);
  }, [chatInputRef, uploadDroppedItems]);

  const onAttachFiles = useCallback((files: File[]) => {
    onDrop(files.map((file) => ({ kind: "file", file })));
  }, [onDrop]);

  return { onAttachFiles, ...useDragDrop(onDrop) };
}
