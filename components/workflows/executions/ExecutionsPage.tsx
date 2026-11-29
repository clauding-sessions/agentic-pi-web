"use client";

// [agentic-fork] Overview › Executions (09-ui.md §2.2). A row opens the execution in its workflow's
// editor frame.

import { useI18n } from "@/hooks/useI18n";
import { useWorkflows } from "../WorkflowsApp";
import { ExecutionsList } from "./ExecutionsList";

export function ExecutionsPage() {
  const { t } = useI18n();
  const { navigate } = useWorkflows();
  return (
    <div className="wf-page">
      <header className="wf-page-head">
        <h1>{t("workflows.nav.executions")}</h1>
      </header>
      <ExecutionsList onOpen={(execution) => navigate(`/workflows/${encodeURIComponent(execution.workflowId)}/executions/${encodeURIComponent(execution.id)}`)} />
    </div>
  );
}
