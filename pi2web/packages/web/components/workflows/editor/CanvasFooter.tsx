// [agentic-fork] Under the canvas (09-ui.md §3.4): zoom, tidy up, undo and redo, the shortcut help,
// and Execute workflow with the trigger to start from when there are several.
import type { WorkflowEditorController } from "@/hooks/workflows/useWorkflowEditor";
import { useI18n } from "@/hooks/useI18n";
import { editorPath } from "@/lib/workflows/client/editor-ui";
import { isFinished } from "@/lib/workflows/client/run-state";
import type { EditorAction } from "@/lib/workflows/client/shortcuts";
import { Spinner, WfIcon } from "../icons";
import { useWorkflows } from "../WorkflowsApp";

const ZOOM: { action: EditorAction; icon: string; label: string; key: string }[] = [
  { action: "zoomFit", icon: "fit", label: "workflows.editor.zoomFit", key: "1" },
  { action: "zoomIn", icon: "plus", label: "workflows.editor.zoomIn", key: "+" },
  { action: "zoomOut", icon: "minus", label: "workflows.editor.zoomOut", key: "-" },
  { action: "zoomReset", icon: "zoom-reset", label: "workflows.editor.zoomReset", key: "0" },
];

export function CanvasFooter({ editor }: { editor: WorkflowEditorController }) {
  const { t } = useI18n();
  const { navigate } = useWorkflows();
  const { store, state, mobile, run, runAction, empty, workflow } = editor;
  const { view, executionId } = run.run;
  return (
    <footer className="wf-canvas-footer">
      <div className="wf-canvas-tools" role="toolbar" aria-label={t("workflows.editor.canvasTools")}>
        {ZOOM.map((entry) => (
          <button key={entry.action} type="button" className="wf-icon-btn" onClick={() => runAction(entry.action)} title={`${t(entry.label)} (${entry.key})`} aria-label={t(entry.label)}><WfIcon name={entry.icon} size={16} /></button>
        ))}
        {!mobile && (
          <>
            <button type="button" className="wf-icon-btn" onClick={editor.editing.tidy} title={`${t("workflows.editor.tidyUp")} (Shift+Alt+T)`} aria-label={t("workflows.editor.tidyUp")}><WfIcon name="workflow" size={16} /></button>
            <button type="button" className="wf-icon-btn" onClick={() => store.undo()} disabled={!state.canUndo} title={`${t("workflows.editor.undo")} (Ctrl+Z)`} aria-label={t("workflows.editor.undo")}><WfIcon name="undo" size={16} /></button>
            <button type="button" className="wf-icon-btn" onClick={() => store.redo()} disabled={!state.canRedo} title={`${t("workflows.editor.redo")} (Ctrl+Shift+Z)`} aria-label={t("workflows.editor.redo")}><WfIcon name="redo" size={16} /></button>
            <button type="button" className="wf-icon-btn" onClick={() => editor.dialogs.setHelp(true)} title={`${t("workflows.editor.shortcuts")} (?)`} aria-label={t("workflows.editor.shortcuts")}>?</button>
          </>
        )}
      </div>
      <div className="wf-execute">
        {run.triggers.length > 1 && (
          <select className="wf-input wf-input-narrow" value={run.trigger || run.triggers[0].name} onChange={(event) => run.setTrigger(event.target.value)} aria-label={t("workflows.editor.trigger")}>
            {run.triggers.map((node) => <option key={node.id} value={node.name}>{node.name}</option>)}
          </select>
        )}
        {run.running ? (
          <button type="button" className="wf-btn wf-btn-lg" onClick={() => void run.stopRun()}>
            <Spinner size={16} /> {t("workflows.editor.stop")}
          </button>
        ) : (
          <button type="button" className="wf-btn wf-btn-primary wf-btn-lg" onClick={() => void run.startRun()} disabled={empty} title="Ctrl+Enter">
            <WfIcon name="play" size={16} /> {t("workflows.editor.execute")}
          </button>
        )}
        {view.status && isFinished(view.status) && (
          <button type="button" className="wf-link wf-run-result" onClick={() => executionId && navigate(editorPath(workflow.id, "executions", executionId), { withinEditor: true })}>
            {t(`workflows.status.${view.status}`)}
          </button>
        )}
      </div>
    </footer>
  );
}
