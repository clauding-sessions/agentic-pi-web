// [agentic-fork] The editor's keyboard shortcuts (09-ui.md §3.4) as a pure mapping from a keydown
// to an action, so the table is testable. Only Ctrl/Cmd+S and Ctrl/Cmd+Enter work while typing in
// a field; Cmd counts as Ctrl on macOS.

export type EditorAction =
  | "openCreator"
  | "executeWorkflow"
  | "executeStep"
  | "save"
  | "openNdv"
  | "rename"
  | "toggleDisabled"
  | "togglePin"
  | "addSticky"
  | "selectAll"
  | "copy"
  | "cut"
  | "paste"
  | "duplicate"
  | "undo"
  | "redo"
  | "delete"
  | "zoomFit"
  | "zoomReset"
  | "zoomIn"
  | "zoomOut"
  | "tidyUp"
  | "selectLeft"
  | "selectRight"
  | "selectUp"
  | "selectDown"
  | "escape"
  | "builder"
  | "help";

export interface KeyLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export function editorActionFor(event: KeyLike, typing: boolean): EditorAction | null {
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (mod && !event.altKey && key === "s") return "save";
  if (mod && key === "Enter") return "executeWorkflow";
  if (typing) return null;
  if (mod && !event.altKey) {
    switch (key) {
      case "a": return "selectAll";
      case "c": return "copy";
      case "x": return "cut";
      case "v": return "paste";
      case "d": return "duplicate";
      case "z": return event.shiftKey ? "redo" : "undo";
      case "y": return "redo";
      case "i": return "builder";
      default: return null;
    }
  }
  // Alt+Shift+T: macOS reports a different `key` with Option held, so the physical key decides.
  if (event.shiftKey && event.altKey && (key === "t" || event.code === "KeyT")) return "tidyUp";
  if (event.altKey) return null;
  if (event.shiftKey) {
    if (key === "Enter") return "executeStep";
    if (key === "s") return "addSticky";
    if (key === "?") return "help";
    if (key === "+") return "zoomIn";
    return null;
  }
  switch (key) {
    case "Tab":
    case "n": return "openCreator";
    case "Enter": return "openNdv";
    case "F2": return "rename";
    case "d": return "toggleDisabled";
    case "p": return "togglePin";
    case "Delete":
    case "Backspace": return "delete";
    case "1": return "zoomFit";
    case "0": return "zoomReset";
    case "+":
    case "=": return "zoomIn";
    case "-": return "zoomOut";
    case "ArrowLeft": return "selectLeft";
    case "ArrowRight": return "selectRight";
    case "ArrowUp": return "selectUp";
    case "ArrowDown": return "selectDown";
    case "Escape": return "escape";
    case "?": return "help";
    default: return null;
  }
}

export function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element || typeof element.tagName !== "string") return false;
  const tag = element.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || element.isContentEditable === true;
}

/** The rows of the `?` overview, in the order of the spec's table. */
export const SHORTCUT_TABLE: readonly [string, string][] = [
  ["Tab / N", "workflows.shortcut.openCreator"],
  ["Ctrl+Enter", "workflows.shortcut.executeWorkflow"],
  ["Shift+Enter", "workflows.shortcut.executeStep"],
  ["Ctrl+S", "workflows.shortcut.save"],
  ["Enter", "workflows.shortcut.openNdv"],
  ["F2", "workflows.shortcut.rename"],
  ["D", "workflows.shortcut.toggleDisabled"],
  ["P", "workflows.shortcut.togglePin"],
  ["Shift+S", "workflows.shortcut.addSticky"],
  ["Ctrl+A / C / X / V / D", "workflows.shortcut.clipboard"],
  ["Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y", "workflows.shortcut.undoRedo"],
  ["Ctrl+I", "workflows.shortcut.builder"],
  ["Del / Backspace", "workflows.shortcut.delete"],
  ["1 / 0 / + / -", "workflows.shortcut.zoom"],
  ["Shift+Alt+T", "workflows.shortcut.tidyUp"],
  ["← → ↑ ↓", "workflows.shortcut.navigate"],
  ["Esc", "workflows.shortcut.escape"],
];

/** The canvas is read-only while a proposal or an old version is shown (10 §4); these actions still work. */
const PREVIEW_ACTIONS: ReadonlySet<EditorAction> = new Set(["zoomFit", "zoomReset", "zoomIn", "zoomOut", "escape", "help", "builder", "save"]);

export function allowedWhilePreviewing(action: EditorAction): boolean {
  return PREVIEW_ACTIONS.has(action);
}

/** An open node or rename dialog keeps its keys but Save and Execute; the Node Creator also lets Esc through. */
export function reachesCanvas(action: EditorAction, open: { dialog: boolean; creator: boolean }): boolean {
  const global = action === "save" || action === "executeWorkflow";
  if (open.dialog) return global;
  if (open.creator) return global || action === "escape";
  return true;
}
