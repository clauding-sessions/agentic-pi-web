// [agentic-fork] The editor's Executions tab (09-ui.md §7): the workflow's runs beside the chosen one.
import { useI18n } from "@/hooks/useI18n";
import { editorPath } from "@/lib/workflows/client/editor-ui";
import { ExecutionDetail } from "../executions/ExecutionDetail";
import { ExecutionsList } from "../executions/ExecutionsList";
import { useWorkflows } from "../WorkflowsApp";

export function EditorExecutionsTab({ workflowId, executionId }: { workflowId: string; executionId?: string }) {
  const { t } = useI18n();
  const { navigate } = useWorkflows();
  return (
    <div className="wf-editor-executions">
      <div className="wf-editor-exec-list">
        <ExecutionsList
          workflowId={workflowId}
          compact
          {...(executionId ? { selectedId: executionId } : {})}
          onOpen={(execution) => navigate(editorPath(workflowId, "executions", execution.id), { withinEditor: true })}
          onNewest={(execution) => navigate(editorPath(workflowId, "executions", execution.id), { replace: true, withinEditor: true })}
        />
      </div>
      <div className="wf-editor-exec-detail">
        {executionId ? (
          <ExecutionDetail key={executionId} executionId={executionId} onDeleted={() => navigate(editorPath(workflowId, "executions"), { withinEditor: true })} />
        ) : (
          <p className="wf-muted wf-data-empty">{t("workflows.exec.pick")}</p>
        )}
      </div>
    </div>
  );
}
