"use client";

// [agentic-fork] The line above a workflow session's transcript (06-pi-agent.md §10): which workflow,
// execution and node started it, or that it is the workflow's builder, with links.

import { Link } from "@/lib/router";
import { useI18n } from "@/hooks/useI18n";
import type { SessionInfo } from "@/lib/types";
import { WfIcon } from "./icons";

type WorkflowRelation = Extract<NonNullable<SessionInfo["relation"]>, { kind: "workflow" }>;

export function WorkflowOrigin({ relation }: { relation: WorkflowRelation }) {
  const { t } = useI18n();
  const workflowHref = `/workflows/${encodeURIComponent(relation.workflowId)}`;
  return (
    <div className="workflow-origin" role="note">
      <WfIcon name="workflow" size={13} />
      {relation.builder ? (
        <span>{t("workflows.origin.builder")} <Link href={workflowHref}>{t("workflows.origin.openWorkflow")}</Link></span>
      ) : (
        <span>
          {t("workflows.origin.startedBy")} <Link href={workflowHref}>{relation.workflowName}</Link>
          {" · "}<Link href={`${workflowHref}/executions/${encodeURIComponent(relation.executionId)}`}>{t("workflows.origin.execution")}</Link>
          {" · "}{relation.nodeName}
        </span>
      )}
    </div>
  );
}
