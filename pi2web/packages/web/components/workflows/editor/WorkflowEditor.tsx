// [agentic-fork] The workflow editor (09-ui.md §3): header with name, tags, Editor | Executions and
// Save; the canvas with its footer (zoom, tidy up, undo, Execute workflow); the Node Creator on the
// right; the NDV as a modal. All edits go through the EditorStore as undo steps; the state and
// actions are hooks/workflows/useWorkflowEditor.ts, the parts are this folder's Editor* views.

import { ReactFlowProvider } from "@xyflow/react";
import { useEffect, useState } from "react";
import { useWorkflowEditor } from "@/hooks/workflows/useWorkflowEditor";
import { useI18n } from "@/hooks/useI18n";
import { workflowApi, WorkflowApiError, type WorkflowResponse } from "@/lib/api/workflows";
import { errorMessage } from "@/lib/errors";
import { EditorStore } from "@/lib/workflows/client/editor-store";
import { editorPath, type EditorTab } from "@/lib/workflows/client/editor-ui";
import type { NodeTypeDescription } from "@/lib/workflows/node-types";
import { useWorkflows } from "../WorkflowsApp";
import { EditorBanners } from "./EditorBanners";
import { EditorCanvasPane } from "./EditorCanvasPane";
import { EditorContextMenu } from "./ContextMenu";
import { LeaveDialog, RenameDialog, ShortcutHelp } from "./EditorDialogs";
import { EditorExecutionsTab } from "./EditorExecutionsTab";
import { EditorHeader } from "./EditorHeader";
import { EditorNodeDetails, PreviewNodeDetails } from "./EditorNodeDetails";
import { EvaluationsPanel } from "./EvaluationsPanel";

export function WorkflowEditor({ id, tab, executionId }: { id: string; tab: EditorTab; executionId?: string }) {
  const { t } = useI18n();
  const { typesByName, types, navigate } = useWorkflows();
  const [store, setStore] = useState<EditorStore | null>(null);
  const [initial, setInitial] = useState<WorkflowResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    workflowApi.get(id)
      .then((response) => {
        if (!live) return;
        setInitial(response);
        setStore(new EditorStore(response.workflow));
      })
      .catch((reason: unknown) => live && setLoadError(reason instanceof WorkflowApiError && reason.code === "not_found" ? t("workflows.editor.notFound") : errorMessage(reason)));
    return () => {
      live = false;
    };
  }, [id, t]);

  if (loadError) {
    return (
      <div className="wf-page-center">
        <p className="wf-banner wf-banner-error">{loadError}</p>
        <button type="button" className="wf-btn" onClick={() => navigate("/workflows")}>{t("workflows.back")}</button>
      </div>
    );
  }
  if (!store || !types.length) return <div className="wf-page-center"><p className="wf-muted">{t("workflows.loading")}</p></div>;
  return (
    <ReactFlowProvider>
      <EditorBody store={store} initial={initial} tab={tab} executionId={executionId} typesByName={typesByName} />
    </ReactFlowProvider>
  );
}

interface BodyProps {
  store: EditorStore;
  initial: WorkflowResponse | null;
  tab: EditorTab;
  executionId?: string;
  typesByName: Map<string, NodeTypeDescription>;
}

function EditorBody({ store, initial, tab, executionId, typesByName }: BodyProps) {
  const { navigate, setLeaveGuard } = useWorkflows();
  const editor = useWorkflowEditor({ store, initial, tab, typesByName, setLeaveGuard });
  const { workflow, dialogs, leave } = editor;
  const renaming = dialogs.rename;

  return (
    <div className="wf-editor">
      <EditorHeader editor={editor} />
      <EditorBanners editor={editor} />

      {tab === "evaluations" ? (
        <EvaluationsPanel
          workflowId={workflow.id}
          hasTrigger={workflow.nodes.some((node) => node.type === "pi.evaluationTrigger" && !node.disabled)}
          unsaved={editor.state.dirty}
          onOpenExecution={(id) => navigate(editorPath(workflow.id, "executions", id), { withinEditor: true })}
        />
      ) : tab === "executions" ? (
        <EditorExecutionsTab workflowId={workflow.id} {...(executionId ? { executionId } : {})} />
      ) : (
        <EditorCanvasPane editor={editor} />
      )}

      {dialogs.menu && <EditorContextMenu editor={editor} menu={dialogs.menu} />}
      {leave.asking && <LeaveDialog saving={editor.persistence.saving} onAnswer={leave.answer} onSave={leave.saveAndLeave} />}
      <PreviewNodeDetails editor={editor} />
      {renaming && (
        <RenameDialog
          name={renaming}
          onClose={() => dialogs.setRename(null)}
          onRename={(next) => {
            store.select([editor.editing.rename(renaming, next)]);
            dialogs.setRename(null);
          }}
        />
      )}
      {dialogs.help && <ShortcutHelp onClose={() => dialogs.setHelp(false)} />}
      <EditorNodeDetails editor={editor} />
    </div>
  );
}
