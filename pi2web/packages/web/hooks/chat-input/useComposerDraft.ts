// The composer's draft: its text, attached images and quoted-session chips, kept in the draft
// store under the session's key and swapped when the key changes. The refs mirror the state for
// the imperative handle and for callbacks that run before React has flushed an update.
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type RefObject } from "react";
import {
  draftImagesToAttachedImages,
  imageToDraftImage,
  readImageFile,
  revokeImagePreview,
  type AttachedImage,
} from "@/lib/chat-input/attachments";
import { clearDraft, getDraft, setDraft } from "@/lib/chat-input/draft-store";
import { MAX_ATTACHED_IMAGE_BYTES, MAX_ATTACHED_IMAGES } from "@/lib/chat-input/image-attachments";
import type { SessionReferenceTarget } from "@/lib/chat-input/session-reference-target";

interface Options {
  draftKey: string | undefined;
  /** Quote mode: text only, no images. */
  compact: boolean;
  /** Files picked with the attach button, handled like files dropped onto the chat. Without it the button takes images only. */
  onAttachFiles?: (files: File[]) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /**
   * Closes the menus and completions that belonged to the previous draft when another key's
   * draft is swapped in. They read the draft, so they are created after it and bound here late.
   */
  resetMenusRef: RefObject<() => void>;
}

export type ComposerDraft = ReturnType<typeof useComposerDraft>;

export function useComposerDraft({ draftKey, compact, onAttachFiles, textareaRef, resetMenusRef }: Options) {
  const [value, setValue] = useState(() => (draftKey ? getDraft(draftKey)?.value ?? "" : ""));
  const [attachedImages, setAttachedImages] = useState<AttachedImage[]>(() => (
    draftKey ? draftImagesToAttachedImages(getDraft(draftKey)?.images) : []
  ));
  // Quoted sessions show as chips beside the images; their `[title](#session:id)`
  // tokens are written into the message only when it is sent (#1716).
  const [attachedReferences, setAttachedReferences] = useState<SessionReferenceTarget[]>(() => (
    draftKey ? getDraft(draftKey)?.references ?? [] : []
  ));
  const draftKeyRef = useRef(draftKey);
  const valueRef = useRef(value);
  const attachedImagesRef = useRef(attachedImages);
  const attachedReferencesRef = useRef(attachedReferences);
  const pendingImageCountRef = useRef(0);
  valueRef.current = value;
  attachedImagesRef.current = attachedImages;
  attachedReferencesRef.current = attachedReferences;

  const processImageFiles = useCallback(async (files: File[]) => {
    if (compact) return;
    const remaining = Math.max(
      0,
      MAX_ATTACHED_IMAGES - attachedImagesRef.current.length - pendingImageCountRef.current,
    );
    const imageFiles = files
      .filter((f) => f.type.startsWith("image/") && f.size <= MAX_ATTACHED_IMAGE_BYTES)
      .slice(0, remaining);
    if (!imageFiles.length) return;
    pendingImageCountRef.current += imageFiles.length;
    try {
      const newImages = await Promise.all(
        imageFiles.map(async (file) => ({
          ...await readImageFile(file, file.type),
          previewUrl: URL.createObjectURL(file),
        }))
      );
      setAttachedImages((prev) => {
        const accepted = newImages.slice(0, Math.max(0, MAX_ATTACHED_IMAGES - prev.length));
        newImages.slice(accepted.length).forEach(revokeImagePreview);
        const next = [...prev, ...accepted];
        attachedImagesRef.current = next;
        return next;
      });
    } finally {
      pendingImageCountRef.current -= imageFiles.length;
    }
  }, [compact]);

  const handleFilePick = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    // Clearing the value lets the same file be picked again.
    e.target.value = "";
    if (onAttachFiles) onAttachFiles(files);
    else processImageFiles(files);
  }, [onAttachFiles, processImageFiles]);

  const removeImage = useCallback((index: number) => {
    setAttachedImages((prev) => {
      const next = [...prev];
      const [removed] = next.splice(index, 1);
      if (removed) revokeImagePreview(removed);
      attachedImagesRef.current = next;
      return next;
    });
  }, []);

  const removeSessionReference = useCallback((id: string) => {
    setAttachedReferences((prev) => {
      const next = prev.filter((reference) => reference.id !== id);
      attachedReferencesRef.current = next;
      return next;
    });
  }, []);

  const clearImages = useCallback(() => {
    attachedImagesRef.current = [];
    setAttachedImages((prev) => {
      prev.forEach(revokeImagePreview);
      return [];
    });
  }, []);

  /** Empties the draft, here and in the store (also under a key the draft was moved from). */
  const clear = useCallback(() => {
    valueRef.current = "";
    setValue("");
    if (draftKey) clearDraft(draftKey);
    if (draftKeyRef.current && draftKeyRef.current !== draftKey) clearDraft(draftKeyRef.current);
    clearImages();
    attachedReferencesRef.current = [];
    setAttachedReferences([]);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
  }, [clearImages, draftKey, textareaRef]);

  // Runs before the switch below: on a new key it finds the ref still on the old one and stores nothing.
  useEffect(() => {
    if (!draftKey || draftKeyRef.current !== draftKey) return;
    setDraft(draftKey, {
      value,
      images: attachedImages.map(imageToDraftImage),
      references: attachedReferences,
    });
  }, [attachedImages, attachedReferences, draftKey, value]);

  useEffect(() => {
    const previousDraftKey = draftKeyRef.current;
    if (previousDraftKey === draftKey) return;

    if (previousDraftKey) {
      setDraft(previousDraftKey, {
        value: valueRef.current,
        images: attachedImagesRef.current.map(imageToDraftImage),
      });
    }

    const draft = draftKey ? getDraft(draftKey) : null;
    draftKeyRef.current = draftKey;
    resetMenusRef.current();
    const nextValue = draft?.value ?? "";
    const nextImages = draftImagesToAttachedImages(draft?.images);
    const nextReferences = draft?.references ?? [];
    valueRef.current = nextValue;
    attachedImagesRef.current = nextImages;
    attachedReferencesRef.current = nextReferences;
    setValue(nextValue);
    setAttachedReferences(nextReferences);
    setAttachedImages((prev) => {
      prev.forEach(revokeImagePreview);
      return nextImages;
    });
  }, [draftKey, resetMenusRef]);

  useEffect(() => {
    return () => {
      attachedImagesRef.current.forEach(revokeImagePreview);
    };
  }, []);

  return {
    value,
    setValue,
    valueRef,
    attachedImages,
    setAttachedImages,
    attachedImagesRef,
    attachedReferences,
    setAttachedReferences,
    attachedReferencesRef,
    pendingImageCountRef,
    draftKeyRef,
    processImageFiles,
    handleFilePick,
    removeImage,
    removeSessionReference,
    clear,
  };
}
