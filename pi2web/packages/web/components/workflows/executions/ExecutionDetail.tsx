// [agentic-fork] One execution in the editor frame (09-ui.md §7): the read-only canvas of the
// workflow as it ran, status per node and item counts on the edges, live while it runs. A click on
// a node opens the NDV with that run's input and output. On the phone: the nodes as a list.

import { ReactFlowProvider } from "@xyflow/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import { subscribeExecutions, workflowApi, type ExecutionDetail as Detail } from "@/lib/workflows/client/api";
import { requestDebugInEditor } from "@/lib/workflows/client/debug-handoff";
import { isFinished, reduceRunEvent, runViewFromRunData, type RunView } from "@/lib/workflows/client/run-state";
import { WorkflowCanvas } from "../canvas/WorkflowCanvas";
import type { CanvasNodeActions } from "../canvas/CanvasNode";
import { NodeDetailsView } from "../ndv/NodeDetailsView";
import { ItemsView } from "../ndv/DataPanel";
import { ExecutionStatusBadge } from "../StatusBadge";
import { useWorkflows } from "../WorkflowsApp";
import { formatCost, formatDuration, formatTime, itemsLabel } from "@/lib/workflows/client/format";
import { NodeTypeIcon, Spinner, WfIcon } from "../icons";

const NOOP = () => {};

export function ExecutionDetail({ executionId, onDeleted }: { executionId: string; onDeleted: () => void }) {
  const { t, locale } = useI18n();
  const mobile = useIsMobile();
  const { typesByName, navigate } = useWorkflows();
  const [busy, setBusy] = useState(false);
  const [retryMenu, setRetryMenu] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState<RunView | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await workflowApi.execution(executionId);
      setDetail(next);
      setError(null);
      if (isFinished(next.execution.status)) setLive(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [executionId]);

  useEffect(() => {
    setDetail(null);
    setLive(null);
    void load();
  }, [load]);

  const running = detail ? !isFinished(detail.execution.status) : false;
  useEffect(() => {
    if (!running) return;
    return subscribeExecutions({ executionId }, (event) => {
      setLive((current) => reduceRunEvent(current ?? runViewFromRunData(detail?.runData, "running", executionId), event));
      if (event.type === "execution_finished" || event.type === "node_finished") void load();
    });
  }, [running, executionId, load, detail?.runData]);

  const view = useMemo(() => live ?? runViewFromRunData(detail?.runData, detail?.execution.status, executionId), [live, detail, executionId]);

  const actions = useMemo<CanvasNodeActions>(() => ({
    open: setOpen,
    addFromOutput: NOOP,
    executeStep: NOOP,
    toggleDisabled: NOOP,
    remove: NOOP,
    menu: NOOP,
    resizeSticky: NOOP,
  }), []);

  const stop = async () => {
    try {
      await workflowApi.stopExecution(executionId);
      void load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const retry = async (useCurrentWorkflow: boolean) => {
    if (!detail) return;
    setRetryMenu(false);
    setBusy(true);
    try {
      const { executionId: next } = await workflowApi.retryExecution(executionId, useCurrentWorkflow);
      navigate(`/workflows/${encodeURIComponent(detail.execution.workflowId)}/executions/${encodeURIComponent(next)}`, { withinEditor: true });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const resume = async () => {
    setBusy(true);
    try {
      await workflowApi.resumeExecution(executionId);
      void load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const debugInEditor = () => {
    if (!detail) return;
    requestDebugInEditor(detail.execution.workflowId, executionId);
    navigate(`/workflows/${encodeURIComponent(detail.execution.workflowId)}`, { withinEditor: true });
  };

  const remove = async () => {
    if (!window.confirm(t("workflows.exec.confirmDelete", { count: 1 }))) return;
    try {
      await workflowApi.deleteExecutions([executionId]);
      onDeleted();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  if (error && !detail) return <p className="wf-banner wf-banner-error" role="alert">{error}</p>;
  if (!detail) return <p className="wf-muted wf-data-empty">{t("workflows.loading")}</p>;
  const { execution, workflow } = detail;
  const openNode = open && workflow ? workflow.nodes.find((node) => node.name === open) : undefined;

  return (
    <div className="wf-exec-detail">
      <header className="wf-exec-head">
        <ExecutionStatusBadge status={execution.status} />
        <span className="wf-muted">{formatTime(execution.startedAt ?? execution.createdAt, locale)}</span>
        <span className="wf-muted">{formatDuration(execution.durationMs)}</span>
        <span className="wf-muted">{t(`workflows.mode.${execution.mode}`)}</span>
        {execution.costUsd > 0 && <span className="wf-muted">{formatCost(execution.costUsd)}</span>}
        <span className="wf-mono wf-muted">#{execution.id.slice(0, 8)}</span>
        <span className="wf-spacer" />
        {execution.status === "waiting" && (
          <>
            <span className="wf-muted">{execution.waitTill ? t("workflows.exec.waitingUntil", { time: formatTime(execution.waitTill, locale) }) : t("workflows.exec.waitingForCall")}</span>
            <button type="button" className="wf-btn wf-btn-sm" disabled={busy} onClick={() => void resume()}><WfIcon name="play" size={14} /> {t("workflows.exec.resume")}</button>
          </>
        )}
        {running && <button type="button" className="wf-btn wf-btn-sm" onClick={() => void stop()}><WfIcon name="stop" size={14} /> {t("workflows.exec.stop")}</button>}
        {!running && workflow && <button type="button" className="wf-btn wf-btn-ghost wf-btn-sm" onClick={debugInEditor}><WfIcon name="pin" size={14} /> {t("workflows.exec.debug")}</button>}
        {(execution.status === "error" || execution.status === "crashed" || execution.status === "canceled") && (
          <span className="wf-menu-anchor">
            <button type="button" className="wf-btn wf-btn-sm" aria-haspopup="menu" aria-expanded={retryMenu} disabled={busy} onClick={() => setRetryMenu((value) => !value)}>
              <WfIcon name="redo" size={14} /> {t("workflows.exec.retry")}
            </button>
            {retryMenu && (
              <span className="wf-menu wf-menu-right" role="menu" onKeyDown={(event) => event.key === "Escape" && setRetryMenu(false)}>
                <button type="button" role="menuitem" autoFocus onClick={() => void retry(true)}>{t("workflows.exec.retryCurrent")}</button>
                <button type="button" role="menuitem" onClick={() => void retry(false)}>{t("workflows.exec.retryOriginal")}</button>
              </span>
            )}
          </span>
        )}
        {!running && <button type="button" className="wf-btn wf-btn-ghost wf-btn-sm" onClick={() => void remove()}><WfIcon name="trash" size={14} /> {t("workflows.exec.delete")}</button>}
      </header>
      {execution.errorMessage && (
        <p className="wf-banner wf-banner-error" role="alert">
          {execution.errorNode ? <strong>{execution.errorNode}: </strong> : null}{execution.errorMessage}
        </p>
      )}
      {!workflow ? (
        <p className="wf-muted wf-data-empty">{t("workflows.exec.noData")}</p>
      ) : mobile ? (
        <ul className="wf-exec-nodes">
          {workflow.nodes.filter((node) => node.type !== "core.stickyNote").map((node) => {
            const run = view.nodes[node.name];
            const runs = detail.runData?.[node.name];
            const items = runs?.[runs.length - 1]?.data?.main?.[0] ?? [];
            return (
              <li key={node.id}>
                <details>
                  <summary>
                    <NodeTypeIcon icon={typesByName.get(node.type)?.icon} size={16} />
                    <span className="wf-exec-node-name">{node.name}</span>
                    {run ? (run.status === "running" ? <Spinner size={14} /> : <span className={`wf-status wf-status-${run.status === "success" ? "success" : run.status === "error" ? "error" : "canceled"}`}>{t(`workflows.status.${run.status}`)}</span>) : <span className="wf-muted">{t("workflows.exec.notRun")}</span>}
                    {run && <span className="wf-muted">{itemsLabel(t, run.itemCounts.reduce((sum, count) => sum + count, 0))}</span>}
                  </summary>
                  {run?.error ? <p className="wf-field-error">{run.error.message}</p> : <ItemsView items={items} mode="json" />}
                </details>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="wf-canvas-host is-readonly">
          <ReactFlowProvider>
            <WorkflowCanvas
              workflow={workflow}
              types={typesByName}
              run={view}
              issues={[]}
              selection={open ? [open] : []}
              readOnly
              actions={actions}
              onSelect={(names) => {
                if (names.length === 1) setOpen(names[0]);
              }}
            />
          </ReactFlowProvider>
        </div>
      )}
      {openNode && workflow && (
        <NodeDetailsView
          node={openNode}
          description={typesByName.get(openNode.type)}
          workflow={workflow}
          runData={detail.runData}
          agentRuns={detail.agentRuns}
          issues={[]}
          readOnly
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
