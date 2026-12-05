// [agentic-fork] Executions as a table (global, 09-ui.md §2.2) or a narrow list (in the editor,
// §7). Live: any start or finish event reloads the first page; status filter, multi-select delete,
// cursor paging.

import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { subscribeExecutions, workflowApi, type ExecutionPage } from "@/lib/api/workflows";
import type { ExecutionStatus, ExecutionSummary } from "@/lib/workflows/types";
import { ExecutionStatusBadge } from "../StatusBadge";
import { formatCost, formatDuration, formatTime } from "@/lib/workflows/client/format";
import { WfIcon } from "../icons";

const MODES = ["manual", "trigger", "webhook", "retry", "integrated", "error", "builder_test", "evaluation"] as const;
const STATUSES: ExecutionStatus[] = ["running", "success", "error", "canceled", "crashed", "waiting"];

export interface ExecutionsListProps {
  workflowId?: string;
  compact?: boolean;
  selectedId?: string;
  onOpen: (execution: ExecutionSummary) => void;
  /** Called once with the newest execution when nothing is selected (the editor opens it, like n8n). */
  onNewest?: (execution: ExecutionSummary) => void;
}

function duration(execution: ExecutionSummary): number | undefined {
  if (execution.durationMs !== undefined) return execution.durationMs;
  if (execution.startedAt && execution.status === "running") return Date.now() - Date.parse(execution.startedAt);
  return undefined;
}

export function ExecutionsList({ workflowId, compact = false, selectedId, onOpen, onNewest }: ExecutionsListProps) {
  const { t, locale } = useI18n();
  const [page, setPage] = useState<ExecutionPage | null>(null);
  const [status, setStatus] = useState<string>("");
  // [agentic-fork] 09 §2.2: mode, time range and (on the global page) workflow filters.
  const [mode, setMode] = useState<string>("");
  const [range, setRange] = useState<string>("");
  const [workflowFilter, setWorkflowFilter] = useState<string>("");
  const [custom, setCustom] = useState<string>("");
  const [workflowOptions, setWorkflowOptions] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    if (workflowId || compact) return;
    workflowApi.list().then((body) => setWorkflowOptions(body.items.map((item) => ({ id: item.id, name: item.name })))).catch(() => undefined);
  }, [workflowId, compact]);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const reloadTimer = useRef<number | null>(null);

  const load = useCallback(async (cursor?: string) => {
    try {
      const scope = workflowId ?? workflowFilter;
      // "key=value" filters on custom data.
      const separator = custom.indexOf("=");
      const customFilter = separator > 0 ? { customKey: custom.slice(0, separator).trim(), customValue: custom.slice(separator + 1).trim() } : undefined;
      const from = range ? new Date(Date.now() - Number(range) * 3_600_000).toISOString() : "";
      const next = await workflowApi.executions({ ...(scope ? { workflowId: scope } : {}), ...(status ? { status } : {}), ...(mode ? { mode } : {}), ...(from ? { from } : {}), ...(customFilter ? customFilter : {}), ...(cursor ? { cursor } : {}), limit: 50 });
      setPage((current) => (cursor && current ? { ...next, items: [...current.items, ...next.items] } : next));
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [workflowId, status, mode, range, workflowFilter, custom]);

  useEffect(() => {
    void load();
  }, [load]);

  const offered = useRef(false);
  useEffect(() => {
    if (offered.current || selectedId || !onNewest || !page?.items.length) return;
    offered.current = true;
    onNewest(page.items[0]);
  }, [page, selectedId, onNewest]);

  useEffect(() => subscribeExecutions(workflowId ? { workflowId } : {}, (event) => {
    if (event.type !== "execution_started" && event.type !== "execution_finished" && event.type !== "execution_waiting" && event.type !== "queue_changed") return;
    if (reloadTimer.current) window.clearTimeout(reloadTimer.current);
    reloadTimer.current = window.setTimeout(() => void load(), 250);
  }), [workflowId, load]);

  const remove = async () => {
    const ids = [...checked];
    if (!ids.length || !window.confirm(t("workflows.exec.confirmDelete", { count: ids.length }))) return;
    try {
      await workflowApi.deleteExecutions(ids);
      setChecked(new Set());
      void load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const toggle = (id: string) => setChecked((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const items = page?.items ?? [];
  const nextCursor = page?.nextCursor;
  return (
    <div className={`wf-executions${compact ? " is-compact" : ""}`}>
      <div className="wf-toolbar">
        <select className="wf-input" value={status} onChange={(event) => setStatus(event.target.value)} aria-label={t("workflows.exec.filterStatus")}>
          <option value="">{t("workflows.exec.allStatuses")}</option>
          {STATUSES.map((entry) => <option key={entry} value={entry}>{t(`workflows.status.${entry}`)}</option>)}
        </select>
        {!compact && (
          <>
            {!workflowId && (
              <select className="wf-input" value={workflowFilter} onChange={(event) => setWorkflowFilter(event.target.value)} aria-label={t("workflows.exec.workflow")}>
                <option value="">{t("workflows.list.filterAll")}</option>
                {workflowOptions.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
              </select>
            )}
            <select className="wf-input" value={mode} onChange={(event) => setMode(event.target.value)} aria-label={t("workflows.exec.mode")}>
              <option value="">{t("workflows.exec.allModes")}</option>
              {MODES.map((entry) => <option key={entry} value={entry}>{t(`workflows.mode.${entry}`)}</option>)}
            </select>
            <select className="wf-input" value={range} onChange={(event) => setRange(event.target.value)} aria-label={t("workflows.insights.range")}>
              <option value="">{t("workflows.exec.anyTime")}</option>
              <option value="24">{t("workflows.insights.range24h")}</option>
              <option value="168">{t("workflows.insights.range7d")}</option>
              <option value="720">{t("workflows.insights.range30d")}</option>
            </select>
            <input className="wf-input wf-input-narrow" placeholder={t("workflows.exec.customPlaceholder")} aria-label={t("workflows.exec.customData")} defaultValue={custom} onKeyDown={(event) => {
              if (event.key === "Enter") setCustom(event.currentTarget.value.trim());
            }} onBlur={(event) => setCustom(event.currentTarget.value.trim())} />
          </>
        )}
        {page && !compact && (page.running > 0 || page.queued > 0) && (
          <span className="wf-muted" role="status">{t("workflows.exec.runningQueued", { running: page.running, queued: page.queued })}</span>
        )}
        <span className="wf-spacer" />
        {checked.size > 0 && (
          <button type="button" className="wf-btn wf-btn-danger wf-btn-sm" onClick={() => void remove()}>
            <WfIcon name="trash" size={14} /> {t("workflows.exec.deleteSelected", { count: checked.size })}
          </button>
        )}
      </div>
      {error && <p className="wf-banner wf-banner-error" role="alert">{error}</p>}
      {page && items.length === 0 && <p className="wf-muted wf-data-empty">{t("workflows.exec.none")}</p>}
      {items.length > 0 && compact && (
        <ul className="wf-exec-list" aria-label={t("workflows.nav.executions")}>
          {items.map((execution) => (
            <li key={execution.id}>
              <button type="button" className={`wf-exec-item${execution.id === selectedId ? " is-on" : ""}`} aria-current={execution.id === selectedId ? "true" : undefined} onClick={() => onOpen(execution)}>
                <ExecutionStatusBadge status={execution.status} compact />
                <span className="wf-exec-item-text">
                  <span>{formatTime(execution.startedAt ?? execution.createdAt, locale)}</span>
                  <span className="wf-muted">{t(`workflows.mode.${execution.mode}`)} · {formatDuration(duration(execution))}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {items.length > 0 && !compact && (
        <div className="wf-table-wrap">
          <table className="wf-table wf-exec-table">
            <thead>
              <tr>
                <th scope="col"><span className="wf-sr-only">{t("workflows.exec.select")}</span></th>
                <th scope="col">{t("workflows.exec.status")}</th>
                <th scope="col">{t("workflows.exec.workflow")}</th>
                <th scope="col">{t("workflows.exec.started")}</th>
                <th scope="col">{t("workflows.exec.duration")}</th>
                <th scope="col">{t("workflows.exec.mode")}</th>
                <th scope="col">{t("workflows.exec.cost")}</th>
                <th scope="col">{t("workflows.exec.tokens")}</th>
                <th scope="col">ID</th>
              </tr>
            </thead>
            <tbody>
              {items.map((execution) => (
                <tr key={execution.id} className="wf-exec-row" onClick={() => onOpen(execution)}>
                  <td onClick={(event) => event.stopPropagation()}>
                    <input type="checkbox" checked={checked.has(execution.id)} disabled={execution.status === "running"} onChange={() => toggle(execution.id)} aria-label={t("workflows.exec.selectOne", { id: execution.id })} />
                  </td>
                  <td><ExecutionStatusBadge status={execution.status} /></td>
                  <td>
                    <button type="button" className="wf-link" onClick={(event) => { event.stopPropagation(); onOpen(execution); }}>{execution.workflowName}</button>
                  </td>
                  <td>{formatTime(execution.startedAt ?? execution.createdAt, locale)}</td>
                  <td>{formatDuration(duration(execution))}</td>
                  <td>{t(`workflows.mode.${execution.mode}`)}</td>
                  <td>{formatCost(execution.costUsd)}</td>
                  <td>{(execution.tokens.input + execution.tokens.output).toLocaleString(locale)}</td>
                  <td className="wf-mono wf-muted">{execution.id.slice(0, 8)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {nextCursor && (
        <button type="button" className="wf-btn wf-btn-ghost wf-btn-sm" onClick={() => void load(nextCursor)}>{t("workflows.exec.more")}</button>
      )}
    </div>
  );
}
