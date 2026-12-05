// [agentic-fork] The canvas's context menu (09-ui.md §3.3): a node's actions, or the pane's, each
// with its shortcut. Arrow keys move through it; Esc or a click outside closes it.
import { useCallback, useEffect, useRef } from "react";
import type { WorkflowEditorController } from "@/hooks/workflows/useWorkflowEditor";
import { useI18n } from "@/hooks/useI18n";
import { copyFragment, lastCopiedFragment } from "@/lib/workflows/client/clipboard";
import { contextMenuPosition, type EditorMenu } from "@/lib/workflows/client/editor-ui";

interface MenuItem {
  label: string;
  shortcut?: string;
  danger?: boolean;
  run: () => void;
}

/** The menu the editor has open, with the entries for a node or for the pane. */
export function EditorContextMenu({ editor, menu }: { editor: WorkflowEditorController; menu: EditorMenu }) {
  const { t } = useI18n();
  const { store, workflow, editing, dialogs, run, empty } = editor;
  const { setMenu } = dialogs;
  // Stable, so the menu keeps its focus while the editor renders again.
  const close = useCallback(() => setMenu(null), [setMenu]);
  const selection = () => store.getSnapshot().selection;
  const items: MenuItem[] = menu.kind === "node" ? [
    { label: t("workflows.menu.open"), shortcut: "Enter", run: () => dialogs.setNdv(menu.name) },
    { label: t("workflows.node.executeStep"), shortcut: "Shift+Enter", run: () => void run.startRun(menu.name) },
    { label: t("workflows.menu.rename"), shortcut: "F2", run: () => dialogs.setRename(menu.name) },
    { label: t("workflows.menu.duplicate"), shortcut: "Ctrl+D", run: () => editing.duplicate(selection()) },
    { label: t("workflows.menu.copy"), shortcut: "Ctrl+C", run: () => editing.copy(copyFragment(store.getSnapshot().workflow, selection())) },
    { label: workflow.nodes.find((node) => node.name === menu.name)?.disabled ? t("workflows.node.enable") : t("workflows.node.disable"), shortcut: "D", run: () => editing.toggleDisabled(selection()) },
    { label: workflow.pinData?.[menu.name] ? t("workflows.ndv.unpin") : t("workflows.ndv.pin"), shortcut: "P", run: () => editing.togglePin(menu.name) },
    { label: t("workflows.node.delete"), shortcut: "Del", danger: true, run: () => editing.remove(selection()) },
  ] : [
    { label: t("workflows.menu.addNode"), shortcut: "Tab", run: () => dialogs.setCreator({ mode: empty ? "trigger" : "all", at: menu.flow }) },
    { label: t("workflows.menu.addSticky"), shortcut: "Shift+S", run: () => editing.addSticky(menu.flow) },
    { label: t("workflows.menu.selectAll"), shortcut: "Ctrl+A", run: () => store.select(workflow.nodes.map((node) => node.name)) },
    { label: t("workflows.editor.tidyUp"), shortcut: "Shift+Alt+T", run: editing.tidy },
    { label: t("workflows.menu.paste"), shortcut: "Ctrl+V", run: () => {
      const fallback = () => editing.paste(lastCopiedFragment(), menu.flow);
      if (navigator.clipboard?.readText) void navigator.clipboard.readText().then((text) => editing.paste(text, menu.flow) || fallback()).catch(fallback);
      else fallback();
    } },
  ];
  return <ContextMenu at={menu} items={items} onClose={close} />;
}

function ContextMenu({ at, items, onClose }: { at: { x: number; y: number }; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("button")?.focus();
    const close = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [onClose]);
  const position = contextMenuPosition(at, items.length, typeof window !== "undefined" ? { width: window.innerWidth, height: window.innerHeight } : { width: 1000, height: 800 });
  return (
    <div ref={ref} className="wf-menu wf-context-menu" role="menu" style={position} onKeyDown={(event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const buttons = [...(ref.current?.querySelectorAll<HTMLElement>("button") ?? [])];
        const index = buttons.indexOf(document.activeElement as HTMLElement);
        buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }
    }}>
      {items.map((item) => (
        <button key={item.label} type="button" role="menuitem" className={item.danger ? "is-danger" : ""} onClick={() => {
          onClose();
          item.run();
        }}>
          <span>{item.label}</span>
          {item.shortcut && <kbd>{item.shortcut}</kbd>}
        </button>
      ))}
    </div>
  );
}
