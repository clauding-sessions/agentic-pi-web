// [agentic-fork] The editor's keyboard (09-ui.md §3.5): one action per shortcut, the toolbar's
// buttons run the same, and copy, cut and paste through the system clipboard. Keys reach the
// canvas only on the Editor tab and past the editor's own dialogs (the NDV handles Esc).
import { useCallback, useEffect } from "react";
import { lastCopiedFragment, copyFragment, rememberCopiedFragment } from "@/lib/workflows/client/clipboard";
import type { EditorStore } from "@/lib/workflows/client/editor-store";
import type { EditorTab } from "@/lib/workflows/client/editor-ui";
import { allowedWhilePreviewing, editorActionFor, isTypingTarget, reachesCanvas, type EditorAction } from "@/lib/workflows/client/shortcuts";
import type { NodeTypeDescription } from "@/lib/workflows/node-types";
import type { CanvasEditing } from "./useCanvasEditing";
import type { CanvasViewport } from "./useCanvasViewport";
import type { EditorDialogs } from "./useEditorDialogs";

interface Options {
  tab: EditorTab;
  store: EditorStore;
  mobile: boolean;
  typesByName: Map<string, NodeTypeDescription>;
  /** A proposal or an old version is on the canvas. */
  previewing: boolean;
  dialogs: EditorDialogs;
  editing: CanvasEditing;
  viewport: CanvasViewport;
  startRun: (destinationNode?: string) => Promise<void>;
  save: () => Promise<boolean>;
  toggleBuilder: () => void;
}

export function useEditorShortcuts({ tab, store, mobile, typesByName, previewing, dialogs, editing, viewport, startRun, save, toggleBuilder }: Options) {
  const runAction = useCallback((action: EditorAction) => {
    if (previewing && !allowedWhilePreviewing(action)) return;
    const current = store.getSnapshot();
    const first = current.selection[0];
    switch (action) {
      case "openCreator": if (!mobile) dialogs.setCreator({ mode: current.workflow.nodes.some((node) => typesByName.get(node.type)?.isTrigger) ? "action" : "trigger" }); break;
      case "executeWorkflow": void startRun(); break;
      case "executeStep": if (first) void startRun(first); break;
      case "save": void save(); break;
      case "openNdv": if (first) dialogs.setNdv(first); break;
      case "rename": if (first) dialogs.setRename(first); break;
      case "toggleDisabled": editing.toggleDisabled(current.selection); break;
      case "togglePin": if (first) editing.togglePin(first); break;
      case "addSticky": editing.addSticky(viewport.pointerAt()); break;
      case "selectAll": store.select(current.workflow.nodes.map((node) => node.name)); break;
      case "duplicate": editing.duplicate(current.selection); break;
      case "undo": store.undo(); break;
      case "redo": store.redo(); break;
      case "delete": editing.remove(current.selection); break;
      case "zoomFit": case "zoomReset": case "zoomIn": case "zoomOut": viewport.zoom(action); break;
      case "tidyUp": editing.tidy(); break;
      case "selectLeft": editing.moveSelection("left"); break;
      case "selectRight": editing.moveSelection("right"); break;
      case "selectUp": editing.moveSelection("up"); break;
      case "selectDown": editing.moveSelection("down"); break;
      case "escape": if (!dialogs.closeTopmost()) store.select([]); break;
      case "help": dialogs.setHelp(true); break;
      case "builder": toggleBuilder(); break;
      default: break;
    }
  }, [previewing, store, mobile, typesByName, dialogs, editing, viewport, startRun, save, toggleBuilder]);

  const { ndv, rename, creator } = dialogs;
  useEffect(() => {
    if (tab !== "editor") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const action = editorActionFor(event, isTypingTarget(event.target));
      if (!action) return;
      if (action === "copy" || action === "cut" || action === "paste") return; // native clipboard events below
      if (!reachesCanvas(action, { dialog: Boolean(ndv || rename), creator: Boolean(creator) })) return;
      event.preventDefault();
      runAction(action);
    };
    const onCopy = (event: ClipboardEvent) => {
      if (isTypingTarget(event.target) || ndv) return;
      const names = store.getSnapshot().selection;
      if (!names.length) return;
      const text = JSON.stringify(copyFragment(store.getSnapshot().workflow, names), null, 2);
      rememberCopiedFragment(text);
      event.clipboardData?.setData("text/plain", text);
      event.preventDefault();
      if (event.type === "cut") editing.remove(names);
    };
    const onPaste = (event: ClipboardEvent) => {
      if (isTypingTarget(event.target) || ndv || mobile) return;
      if (editing.paste(event.clipboardData?.getData("text/plain") ?? lastCopiedFragment())) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCopy);
    document.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCopy);
      document.removeEventListener("paste", onPaste);
    };
  }, [tab, ndv, rename, creator, runAction, store, editing, mobile]);

  return runAction;
}
