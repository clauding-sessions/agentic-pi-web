// [agentic-fork] The editor's header (09-ui.md §3.1): back, the workflow's name and tags, the
// Editor | Executions | Evaluations tabs, Build with pi, Active, Save, and the menu with the
// workflow's settings, its versions and Export.
import { useState } from "react";
import type { WorkflowEditorController } from "@/hooks/workflows/useWorkflowEditor";
import { useI18n } from "@/hooks/useI18n";
import { downloadWorkflow, editorPath, type EditorTab } from "@/lib/workflows/client/editor-ui";
import { ActiveToggle } from "../ActiveToggle";
import { Spinner, WfIcon } from "../icons";
import { useWorkflows } from "../WorkflowsApp";
import { WorkflowSettingsDialog } from "./WorkflowSettingsDialog";

const TABS: { tab: EditorTab; label: string }[] = [
  { tab: "editor", label: "workflows.editor.tabEditor" },
  { tab: "executions", label: "workflows.editor.tabExecutions" },
  { tab: "evaluations", label: "workflows.editor.tabEvaluations" },
];

export function EditorHeader({ editor }: { editor: WorkflowEditorController }) {
  const { t } = useI18n();
  const { navigate } = useWorkflows();
  const { workflow, store, tab, persistence, builder } = editor;
  const { dirty } = editor.state;
  const [settingsOpen, setSettingsOpen] = useState(false);

  const commitName = (name: string) => {
    const trimmed = name.trim();
    if (trimmed && trimmed !== workflow.name) store.apply("workflowMeta", (draft) => ({ ...draft, name: trimmed }));
  };
  const showTab = (next: EditorTab) => {
    if (next !== tab) navigate(editorPath(workflow.id, next), { withinEditor: true });
  };

  return (
    <>
      <header className="wf-editor-head">
        <button type="button" className="wf-icon-btn" onClick={() => navigate("/workflows")} aria-label={t("workflows.back")}><WfIcon name="back" size={18} /></button>
        <input
          key={workflow.name}
          className="wf-title-input"
          defaultValue={workflow.name}
          aria-label={t("workflows.editor.name")}
          onBlur={(event) => commitName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              event.currentTarget.value = workflow.name;
              event.currentTarget.blur();
            }
          }}
        />
        <WorkflowTags editor={editor} />
        <span className="wf-spacer" />
        <div className="wf-seg wf-editor-tabs" role="tablist" aria-label={t("workflows.editor.tabs")}>
          {TABS.map((entry) => (
            <button key={entry.tab} type="button" role="tab" aria-selected={tab === entry.tab} className={tab === entry.tab ? "is-on" : ""} onClick={() => showTab(entry.tab)}>{t(entry.label)}</button>
          ))}
        </div>
        <span className="wf-spacer" />
        {dirty && <span className="wf-dirty" role="status">{t("workflows.editor.unsaved")}</span>}
        <button type="button" className={`wf-btn wf-btn-ghost wf-builder-toggle${builder.open ? " is-on" : ""}`} aria-pressed={builder.open} onClick={builder.toggle} title="Ctrl+I">
          <WfIcon name="sparkles" size={15} /> <span className="wf-hide-narrow">{t("workflows.builder.title")}</span>
        </button>
        <ActiveToggle active={persistence.activation.active} disabled={persistence.manager?.status === "passive"} onToggle={persistence.toggleActive} />
        <button type="button" className="wf-btn wf-btn-primary" disabled={!dirty || persistence.saving} onClick={() => void persistence.save()} title="Ctrl+S">
          {persistence.saving ? <Spinner size={14} /> : null}
          {dirty ? t("workflows.save") : t("workflows.saved")}
        </button>
        <HeaderMenu
          onSettings={() => setSettingsOpen(true)}
          onVersions={editor.versions.openPanel}
          onExport={() => downloadWorkflow(store.getSnapshot().workflow)}
        />
      </header>
      {settingsOpen && (
        <WorkflowSettingsDialog workflowId={workflow.id} settings={workflow.settings} onClose={() => setSettingsOpen(false)} onApply={(settings) => {
          store.apply("workflowMeta", (draft) => ({ ...draft, settings }));
          setSettingsOpen(false);
        }} />
      )}
    </>
  );
}

function WorkflowTags({ editor }: { editor: WorkflowEditorController }) {
  const { t } = useI18n();
  const { workflow, store } = editor;
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <span className="wf-tags">
      {workflow.tags.map((tag) => (
        <span key={tag} className="wf-tag">
          {tag}
          <button type="button" className="wf-tag-x" aria-label={t("workflows.editor.removeTag", { tag })} onClick={() => store.apply("workflowMeta", (current) => ({ ...current, tags: current.tags.filter((entry) => entry !== tag) }))}>×</button>
        </span>
      ))}
      {draft === null ? (
        <button type="button" className="wf-tag wf-tag-add" onClick={() => setDraft("")} aria-label={t("workflows.editor.addTag")}>+</button>
      ) : (
        <input
          className="wf-input wf-tag-input"
          autoFocus
          value={draft}
          aria-label={t("workflows.editor.addTag")}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            const tag = draft.trim();
            if (tag && !workflow.tags.includes(tag)) store.apply("workflowMeta", (current) => ({ ...current, tags: [...current.tags, tag] }));
            setDraft(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") setDraft(null);
          }}
        />
      )}
    </span>
  );
}

function HeaderMenu({ onSettings, onVersions, onExport }: { onSettings: () => void; onVersions: () => void; onExport: () => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const item = (run: () => void) => () => {
    setOpen(false);
    run();
  };
  return (
    <span className="wf-menu-anchor">
      <button type="button" className="wf-icon-btn" aria-haspopup="menu" aria-expanded={open} aria-label={t("workflows.editor.more")} onClick={() => setOpen((value) => !value)}>
        <WfIcon name="more" size={18} />
      </button>
      {open && (
        <span className="wf-menu wf-menu-right" role="menu" onKeyDown={(event) => event.key === "Escape" && setOpen(false)}>
          <button type="button" role="menuitem" autoFocus onClick={item(onSettings)}>{t("workflows.wfSettings.title")}</button>
          <button type="button" role="menuitem" onClick={item(onVersions)}>{t("workflows.versions.title")}</button>
          <button type="button" role="menuitem" onClick={item(onExport)}>{t("workflows.editor.export")}</button>
        </span>
      )}
    </span>
  );
}
