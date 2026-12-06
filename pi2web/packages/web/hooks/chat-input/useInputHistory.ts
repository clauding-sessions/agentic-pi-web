// The composer's history menu: ↑ in an empty composer lists the session's earlier inputs, and the
// one picked becomes the draft. A click outside the menu and the textarea closes it.
import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { autoGrowTextarea, scrollTextareaCaretIntoView } from "@/lib/chat-input/textarea";

interface Options {
  inputHistory: string[];
  extensionUiOpen: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  setValue: Dispatch<SetStateAction<string>>;
  /** Closes the @ and # menus: the picked input replaces the text their tokens were in. */
  closeMentions: () => void;
}

export type InputHistory = ReturnType<typeof useInputHistory>;

export function useInputHistory({ inputHistory, extensionUiOpen, textareaRef, setValue, closeMentions }: Options) {
  const [historyMenuOpen, setHistoryMenuOpen] = useState(false);
  const [historyActiveIndex, setHistoryActiveIndex] = useState(0);
  const historyMenuRef = useRef<HTMLDivElement>(null);
  const historyItemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (historyActiveIndex >= inputHistory.length) {
      setHistoryActiveIndex(Math.max(0, inputHistory.length - 1));
    }
  }, [inputHistory.length, historyActiveIndex]);

  useEffect(() => {
    historyItemRefs.current.length = inputHistory.length;
  }, [inputHistory.length]);

  useEffect(() => {
    if (!historyMenuOpen || extensionUiOpen) return;
    historyItemRefs.current[historyActiveIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [historyActiveIndex, historyMenuOpen, extensionUiOpen]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (historyMenuRef.current && !historyMenuRef.current.contains(e.target as Node) && !textareaRef.current?.contains(e.target as Node)) {
        setHistoryMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [textareaRef]);

  const applyHistoryInput = useCallback((text: string) => {
    setValue(text);
    setHistoryMenuOpen(false);
    setHistoryActiveIndex(0);
    closeMentions();
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(text.length, text.length);
      autoGrowTextarea(ta);
      scrollTextareaCaretIntoView(ta);
    });
  }, [closeMentions, setValue, textareaRef]);

  return {
    open: historyMenuOpen,
    setOpen: setHistoryMenuOpen,
    activeIndex: historyActiveIndex,
    setActiveIndex: setHistoryActiveIndex,
    menuRef: historyMenuRef,
    itemRefs: historyItemRefs,
    apply: applyHistoryInput,
  };
}
