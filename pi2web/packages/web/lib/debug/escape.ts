// Escape closes the debug panel unless a field, menu or dialog on top of it wants the key first.

interface EscapeEvent {
  key: string;
  defaultPrevented: boolean;
  /** Set once a handler stopped it: React's handlers run from `document` too, before the panel's. */
  cancelBubble?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

/**
 * Whether an Escape that reached `document` closes the panel: not one something nearer took
 * (a menu, ChatInput stopping a run: preventDefault; the sidebar's search clearing itself:
 * stopPropagation), not an IME's, and not while a dialog is open over the page. Taking it
 * (preventDefault) keeps the window's Stop shortcut from also stopping the run.
 */
export function shouldCloseDebugPanelOnEscape(event: EscapeEvent, dialogOpen: boolean): boolean {
  return event.key === "Escape"
    && !event.defaultPrevented
    && !event.cancelBubble
    && !event.isComposing
    && event.keyCode !== 229
    && !dialogOpen;
}

/** The part of `document` the panel's Escape reads; tests hand over a stand-in. */
export interface DebugEscapeDocument {
  readonly activeElement: Element | null;
  querySelector(selector: string): Element | null;
}

/**
 * The panel's Escape listener for `document`. `onClose` hears whether focus was inside the panel,
 * which leaves the page with it: the caller then gives focus back to the Debug button. Focus
 * anywhere else (the composer, the button itself) stays where it is.
 */
export function createDebugPanelEscapeListener(
  doc: DebugEscapeDocument,
  panel: () => { contains(other: Element | null): boolean } | null,
  onClose: (restoreFocus: boolean) => void,
): (event: EscapeEvent & { preventDefault(): void }) => void {
  return (event) => {
    if (!shouldCloseDebugPanelOnEscape(event, doc.querySelector('[aria-modal="true"]') !== null)) return;
    event.preventDefault();
    const active = doc.activeElement;
    onClose(Boolean(active && panel()?.contains(active)));
  };
}
