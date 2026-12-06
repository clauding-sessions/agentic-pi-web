// Completions for an extension command's argument (`/deploy sta…`), asked of the extension a
// moment after typing stops. A request or a shown list belongs to one snapshot of the draft
// (text, caret, key): anything that moves on from it drops it, and Escape keeps it closed for
// that snapshot.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { SlashCommandInfo } from "@/lib/agent-session/agent-session-types";
import {
  argumentCompletionIsSuppressed,
  argumentCompletionSnapshotIsCurrent,
  argumentCompletionSnapshotKey,
  getArgumentCompletionTarget,
  ownsArgumentCompletionRequest,
  replaceArgumentCompletion,
  type ArgumentCompleter,
  type ArgumentCompletionItem,
} from "@/lib/chat-input/argument-completion";
import { autoGrowTextarea } from "@/lib/chat-input/textarea";
import { subscribeUpwardMenuMaxHeight } from "@/lib/chat-input/upward-menu";

interface Options {
  value: string;
  setValue: Dispatch<SetStateAction<string>>;
  draftKey: string | undefined;
  draftKeyRef: RefObject<string | undefined>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  isComposingRef: RefObject<boolean>;
  slashCommands: SlashCommandInfo[] | undefined;
  extensionUiOpen: boolean;
  onGetArgumentCompletions?: ArgumentCompleter;
}

export type ArgumentCompletion = ReturnType<typeof useArgumentCompletion>;

export function useArgumentCompletion({ value, setValue, draftKey, draftKeyRef, textareaRef, isComposingRef, slashCommands, extensionUiOpen, onGetArgumentCompletions }: Options) {
  const [argumentCompletions, setArgumentCompletions] = useState<ArgumentCompletionItem[]>([]);
  const [argumentCompletionIndex, setArgumentCompletionIndex] = useState(0);
  const [argumentCompletionMaxHeight, setArgumentCompletionMaxHeight] = useState<number | null>(null);
  const [argumentCaretRevision, setArgumentCaretRevision] = useState(0);
  const argumentCompletionRequestRef = useRef(0);
  const argumentCompletionAbortRef = useRef<AbortController | null>(null);
  const argumentCompletionSnapshotRef = useRef<string | null>(null);
  const argumentCompletionRequestSnapshotRef = useRef<string | null>(null);
  const argumentCompletionSuppressedRef = useRef<string | null>(null);
  const argumentCompletionItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const argumentCompletionMenuRef = useRef<HTMLDivElement>(null);
  const argumentCompletionVisible = !extensionUiOpen && !isComposingRef.current && argumentCompletions.length > 0
    && argumentCompletionSnapshotIsCurrent(argumentCompletionSnapshotRef.current, argumentCompletionSnapshotKey(
      textareaRef.current?.value ?? value,
      textareaRef.current?.selectionStart ?? 0,
      textareaRef.current?.selectionEnd ?? 0,
      draftKey,
    ));

  /** Drops every request and list, Escape's suppression too: the draft was emptied or swapped. */
  const resetArgumentCompletion = useCallback(() => {
    argumentCompletionRequestRef.current += 1;
    argumentCompletionAbortRef.current?.abort();
    argumentCompletionAbortRef.current = null;
    argumentCompletionRequestSnapshotRef.current = null;
    argumentCompletionSnapshotRef.current = null;
    argumentCompletionSuppressedRef.current = null;
    setArgumentCompletions([]);
  }, []);

  useLayoutEffect(() => {
    if (!argumentCompletionVisible || extensionUiOpen) {
      setArgumentCompletionMaxHeight(null);
      return;
    }
    const menu = argumentCompletionMenuRef.current;
    if (!menu) return;
    return subscribeUpwardMenuMaxHeight(menu, (height) => setArgumentCompletionMaxHeight((current) => current === height ? current : height));
  }, [argumentCompletionVisible, extensionUiOpen]);

  useEffect(() => {
    if (argumentCompletionVisible) argumentCompletionItemRefs.current[argumentCompletionIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [argumentCompletionIndex, argumentCompletionVisible]);

  const invalidateArgumentCompletion = useCallback(() => {
    argumentCompletionRequestRef.current += 1;
    argumentCompletionAbortRef.current?.abort();
    argumentCompletionAbortRef.current = null;
    argumentCompletionRequestSnapshotRef.current = null;
    argumentCompletionSnapshotRef.current = null;
    setArgumentCompletions([]);
    setArgumentCaretRevision((revision) => revision + 1);
  }, []);

  useEffect(() => {
    const textarea = textareaRef.current;
    setArgumentCompletions([]);
    argumentCompletionSnapshotRef.current = null;
    argumentCompletionAbortRef.current?.abort();
    argumentCompletionAbortRef.current = null;
    argumentCompletionRequestSnapshotRef.current = null;
    if (!onGetArgumentCompletions || !draftKey || extensionUiOpen || isComposingRef.current || !textarea) return;
    const snapshot = argumentCompletionSnapshotKey(value, textarea.selectionStart, textarea.selectionEnd, draftKey);
    if (argumentCompletionIsSuppressed(snapshot, argumentCompletionSuppressedRef.current) || textarea.selectionStart !== textarea.selectionEnd) return;
    const target = getArgumentCompletionTarget(value, textarea.selectionStart);
    if (!target || !slashCommands?.some((command) => command.name === target.commandName && command.source === "extension")) return;
    const requestId = ++argumentCompletionRequestRef.current;
    const controller = new AbortController();
    argumentCompletionAbortRef.current = controller;
    argumentCompletionRequestSnapshotRef.current = snapshot;
    const timer = window.setTimeout(() => {
      onGetArgumentCompletions(target.commandName, target.prefix, controller.signal).then((items) => {
        const current = textareaRef.current;
        const currentSnapshot = current && argumentCompletionSnapshotKey(current.value, current.selectionStart, current.selectionEnd, draftKeyRef.current);
        const isCurrentRequest = ownsArgumentCompletionRequest(
          requestId,
          argumentCompletionRequestRef.current,
          controller,
          argumentCompletionAbortRef.current,
        );
        if (isCurrentRequest) {
          argumentCompletionRequestSnapshotRef.current = null;
          argumentCompletionAbortRef.current = null;
        }
        if (!isCurrentRequest || controller.signal.aborted || isComposingRef.current || currentSnapshot !== snapshot) return;
        argumentCompletionSnapshotRef.current = snapshot;
        setArgumentCompletions(items ?? []);
        setArgumentCompletionIndex(0);
      }).catch(() => {
        const isCurrentRequest = ownsArgumentCompletionRequest(
          requestId,
          argumentCompletionRequestRef.current,
          controller,
          argumentCompletionAbortRef.current,
        );
        if (isCurrentRequest) {
          argumentCompletionRequestSnapshotRef.current = null;
          argumentCompletionAbortRef.current = null;
        }
        if (isCurrentRequest && !controller.signal.aborted) setArgumentCompletions([]);
      });
    }, 100);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      if (argumentCompletionAbortRef.current === controller) {
        argumentCompletionAbortRef.current = null;
        argumentCompletionRequestSnapshotRef.current = null;
      }
    };
  }, [value, draftKey, draftKeyRef, slashCommands, onGetArgumentCompletions, extensionUiOpen, argumentCaretRevision, textareaRef, isComposingRef]);

  const applyArgumentCompletion = useCallback((item: ArgumentCompletionItem) => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const caret = textarea.selectionStart;
    const snapshot = argumentCompletionSnapshotKey(textarea.value, caret, textarea.selectionEnd, draftKeyRef.current);
    if (argumentCompletionSnapshotRef.current !== snapshot || caret !== textarea.selectionEnd) return;
    const target = getArgumentCompletionTarget(textarea.value, caret);
    if (!target) return;
    replaceArgumentCompletion(textarea, target, item.value, draftKeyRef.current, (snapshot) => {
      argumentCompletionSuppressedRef.current = snapshot;
    });
    setValue(textarea.value);
    setArgumentCompletions([]);
    requestAnimationFrame(() => {
      textarea.focus();
      autoGrowTextarea(textarea);
    });
  }, [draftKeyRef, setValue, textareaRef]);

  return {
    items: argumentCompletions,
    index: argumentCompletionIndex,
    setIndex: setArgumentCompletionIndex,
    visible: argumentCompletionVisible,
    maxHeight: argumentCompletionMaxHeight,
    menuRef: argumentCompletionMenuRef,
    itemRefs: argumentCompletionItemRefs,
    snapshotRef: argumentCompletionSnapshotRef,
    requestSnapshotRef: argumentCompletionRequestSnapshotRef,
    abortRef: argumentCompletionAbortRef,
    suppressedRef: argumentCompletionSuppressedRef,
    apply: applyArgumentCompletion,
    invalidate: invalidateArgumentCompletion,
    reset: resetArgumentCompletion,
  };
}
