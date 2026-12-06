// Argument completion for an extension's slash command (`/deploy sta…`): which text before the
// caret is the argument, which request and which shown list still belong to the draft as it is
// now, and the replacement that keeps the textarea's undo history.
import { replaceTextareaRange } from "@/lib/chat-input/textarea";

/** One completion an extension offers for its command's argument. */
export interface ArgumentCompletionItem {
  value: string;
  label: string;
  description?: string;
}

/** Asks the extension behind `/name` for completions of `prefix`; null when it offers none. */
export type ArgumentCompleter = (name: string, prefix: string, signal: AbortSignal) => Promise<ArgumentCompletionItem[] | null>;

export interface ArgumentCompletionTarget {
  commandName: string;
  prefix: string;
  start: number;
  end: number;
}

export function argumentCompletionSnapshotKey(value: string, start: number, end: number, draftKey: string | undefined): string {
  return JSON.stringify([value, start, end, draftKey]);
}

export function argumentCompletionSnapshotIsCurrent(storedSnapshot: string | null, currentSnapshot: string | null): boolean {
  return storedSnapshot !== null && storedSnapshot === currentSnapshot;
}

export function argumentCompletionIsSuppressed(snapshot: string, suppressedSnapshot: string | null): boolean {
  return snapshot === suppressedSnapshot;
}

export function ownsArgumentCompletionRequest(
  requestId: number,
  currentRequestId: number,
  controller: AbortController,
  currentController: AbortController | null,
): boolean {
  return requestId === currentRequestId && controller === currentController;
}

export function argumentCompletionOwnsEscape(input: {
  visibleResults: boolean;
  pendingRequest: boolean;
  snapshot: string | null;
  suppressedSnapshot: string | null;
}): boolean {
  return input.visibleResults || (input.pendingRequest && input.snapshot !== null && input.suppressedSnapshot !== input.snapshot);
}

export function getArgumentCompletionTarget(value: string, caret: number): ArgumentCompletionTarget | null {
  const beforeCaret = value.slice(0, caret);
  const leadingTrim = beforeCaret.length - beforeCaret.trimStart().length;
  const commandText = beforeCaret.trimStart();
  if (!commandText.startsWith("/")) return null;
  const separator = commandText.indexOf(" ");
  if (separator <= 0) return null;
  return {
    commandName: commandText.slice(1, separator),
    prefix: commandText.slice(separator + 1),
    start: leadingTrim + separator + 1,
    end: caret,
  };
}

export function replaceArgumentCompletion(
  textarea: HTMLTextAreaElement,
  target: ArgumentCompletionTarget,
  value: string,
  draftKey: string | undefined,
  afterNativeInput: (snapshot: string) => void,
): string {
  replaceTextareaRange(textarea, target.start, target.end, value);
  const snapshot = argumentCompletionSnapshotKey(textarea.value, textarea.selectionStart, textarea.selectionEnd, draftKey);
  afterNativeInput(snapshot);
  return snapshot;
}
