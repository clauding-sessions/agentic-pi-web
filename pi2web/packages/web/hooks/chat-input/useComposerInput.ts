// What the textarea's own events do: a change or caret move re-reads the @ and # tokens and
// drops a stale argument completion, an IME composition holds the completions back, and a paste
// attaches images, keeps an HTML paste's links as Markdown, or inserts text the browser dropped.
import { useCallback, useRef, type ChangeEvent, type ClipboardEvent, type CompositionEvent, type RefObject, type SyntheticEvent } from "react";
import type { ArgumentCompletion } from "@/hooks/chat-input/useArgumentCompletion";
import type { ComposerDraft } from "@/hooks/chat-input/useComposerDraft";
import { useComposerKeyDown } from "@/hooks/chat-input/useComposerKeyDown";
import type { ComposerSubmit, ComposerSubmitProps } from "@/hooks/chat-input/useComposerSubmit";
import type { FileMention } from "@/hooks/chat-input/useFileMention";
import type { InputHistory } from "@/hooks/chat-input/useInputHistory";
import type { SessionMention } from "@/hooks/chat-input/useSessionMention";
import type { SlashPalette } from "@/hooks/chat-input/useSlashPalette";
import type { SlashCommandInfo } from "@/lib/agent-session/agent-session-types";
import type { ArgumentCompleter } from "@/lib/chat-input/argument-completion";
import { autoGrowTextarea, replaceLinksWithMarkdown, replaceTextareaRange, scrollTextareaCaretIntoView } from "@/lib/chat-input/textarea";

interface Options {
  draft: ComposerDraft;
  /** Quote mode: pasted images stay out. */
  compact: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  isComposingRef: RefObject<boolean>;
  isMobile: boolean;
  isStreaming: boolean;
  extensionUiOpen: boolean;
  inputHistory: string[];
  slashCommands: SlashCommandInfo[] | undefined;
  argumentCompletion: ArgumentCompletion;
  history: InputHistory;
  slash: SlashPalette;
  fileMention: FileMention;
  sessionMention: SessionMention;
  submit: ComposerSubmit;
  onGetArgumentCompletions?: ArgumentCompleter;
  onSteer?: ComposerSubmitProps["onSteer"];
  onFollowUp?: ComposerSubmitProps["onFollowUp"];
  onAbort: () => void;
}

export type ComposerInputHandlers = ReturnType<typeof useComposerInput>;

export function useComposerInput(options: Options) {
  const { draft, compact, textareaRef, isComposingRef, argumentCompletion, history, fileMention, sessionMention } = options;
  const { valueRef, setValue, processImageFiles } = draft;
  const { suppressedRef: argumentCompletionSuppressedRef, invalidate: invalidateArgumentCompletion } = argumentCompletion;
  const { setOpen: setHistoryMenuOpen } = history;
  const { update: updateAtQuery } = fileMention;
  const { update: updateHashQuery } = sessionMention;
  const lastCompositionEndAtRef = useRef(0);
  const pendingPasteRef = useRef<object | null>(null);

  const onKeyDown = useComposerKeyDown({ ...options, value: draft.value, draftKeyRef: draft.draftKeyRef, lastCompositionEndAtRef });

  const handleInput = useCallback(() => {
    pendingPasteRef.current = null;
    const ta = textareaRef.current;
    if (!ta) return;
    autoGrowTextarea(ta);
  }, [textareaRef]);

  const handlePaste = useCallback((e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imageItems = items.filter((item) => item.type.startsWith("image/"));
    if (!compact && imageItems.length) {
      e.preventDefault();
      const files = imageItems.map((item) => item.getAsFile()).filter((f): f is File => f !== null);
      processImageFiles(files);
      return;
    }

    const html = e.clipboardData.getData("text/html");
    const text = e.clipboardData.getData("text/plain");
    if (text) {
      // A dictation tool that pastes and then restores the clipboard can write
      // it during this event; Chrome then drops its own insertion (#1513). When
      // no input followed the paste, insert the text the event delivered.
      const ta = e.currentTarget;
      const native = e.nativeEvent;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const paste = {};
      pendingPasteRef.current = paste;
      setTimeout(() => {
        if (pendingPasteRef.current !== paste) return;
        pendingPasteRef.current = null;
        if (!native.defaultPrevented && ta.isConnected) replaceTextareaRange(ta, start, end, text);
      }, 0);
    }
    if (!html || !text) return;
    const document = new DOMParser().parseFromString(html, "text/html");
    const links = Array.from(document.querySelectorAll("a[href]"), (link) => {
      const label = link.textContent ?? "";
      const range = document.createRange();
      range.setStart(document.body, 0);
      range.setEndBefore(link);
      return {
        label,
        href: link.getAttribute("href")?.trim() ?? "",
        occurrence: label ? range.toString().split(label).length - 1 : 0,
      };
    });
    const markdown = replaceLinksWithMarkdown(text, links);
    if (markdown === null) return;

    const ta = e.currentTarget;
    const start = ta.selectionStart;
    const nextValue = ta.value.slice(0, start) + markdown + ta.value.slice(ta.selectionEnd);
    e.preventDefault();
    valueRef.current = nextValue;
    setValue(nextValue);
    setHistoryMenuOpen(false);
    updateAtQuery(nextValue, start + markdown.length);
    updateHashQuery(nextValue, start + markdown.length);
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(start + markdown.length, start + markdown.length);
      scrollTextareaCaretIntoView(ta);
    });
  }, [compact, processImageFiles, updateAtQuery, updateHashQuery, valueRef, setValue, setHistoryMenuOpen]);

  return {
    onChange: (e: ChangeEvent<HTMLTextAreaElement>) => {
      valueRef.current = e.target.value;
      argumentCompletionSuppressedRef.current = null;
      invalidateArgumentCompletion();
      setValue(e.target.value);
      setHistoryMenuOpen(false);
      updateAtQuery(e.target.value, e.target.selectionStart);
      updateHashQuery(e.target.value, e.target.selectionStart);
    },
    onSelect: (e: SyntheticEvent<HTMLTextAreaElement>) => {
      const el = e.currentTarget;
      invalidateArgumentCompletion();
      updateAtQuery(el.value, el.selectionStart);
      updateHashQuery(el.value, el.selectionStart);
    },
    onKeyDown,
    onCompositionStart: () => {
      isComposingRef.current = true;
      invalidateArgumentCompletion();
    },
    onCompositionEnd: (e: CompositionEvent<HTMLTextAreaElement>) => {
      isComposingRef.current = false;
      argumentCompletionSuppressedRef.current = null;
      lastCompositionEndAtRef.current = Date.now();
      const el = e.currentTarget;
      setValue(el.value);
      invalidateArgumentCompletion();
      updateAtQuery(el.value, el.selectionStart);
      updateHashQuery(el.value, el.selectionStart);
    },
    onInput: handleInput,
    onPaste: handlePaste,
  };
}
