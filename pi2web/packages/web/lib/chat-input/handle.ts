import type { UserMessage } from "@/lib/types";
import type { SessionReferenceTarget } from "@/lib/session-reference-target";
import type { ChatDraftImage } from "@/lib/draft-store";

// What the page can do with the composer (components/ChatInput.tsx): the shell, the sidebar and the
// transcript insert into it, extensions set its text, and a move carries its draft along.
export interface ChatInputHandle {
  insertText: (text: string) => void;
  /** Add a quoted session's chip: the sidebar's "Insert into chat", a dragged row, or the picker. */
  addSessionReference: (reference: SessionReferenceTarget) => void;
  /** An extension's `setEditorText()`: the draft becomes `text`, as pi's editor `setText()` does (undoable). */
  setText: (text: string) => void;
  /** An extension's `pasteToEditor()`: `text` at the caret as typed, like a paste. */
  pasteText: (text: string) => void;
  /** Insert at the caret as a paragraph of its own: a blockquote must start a line. */
  insertQuote: (text: string) => void;
  insertIfEmpty: (text: string) => void;
  replaceMessage: (message: UserMessage) => void;
  prependText: (text: string) => void;
  addImages: (files: File[]) => void;
  rekeyDraft: (previousKey: string, nextKey: string) => void;
  restoreSubmission: (text: string, images?: ChatDraftImage[], targetDraftKey?: string) => void;
  focus: () => void;
}
