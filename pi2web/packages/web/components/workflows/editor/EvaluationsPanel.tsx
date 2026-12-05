// [agentic-fork] Editor › Evaluations (plan §2.1, P6): the workflow's test dataset (rows of input
// and expected output, edited as JSON), "Run evaluation" over the saved version, and past runs
// with their average metrics, the change to the run before and each row's result.

import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { workflowApi } from "@/lib/api/workflows";
import type { EvaluationResult, EvaluationRunSummary } from "@/lib/workflows/evaluations";
import { formatCost, formatTime } from "@/lib/workflows/client/format";
import { Spinner, WfIcon } from "../icons";

const EXAMPLE = `[
  { "input": { "question": "What is the capital of France?" }, "expected": "Paris" }
]`;

function metricText(value: number | undefined): string {
  return value === undefined ? "–" : String(Math.round(value * 1000) / 1000);
}

export function EvaluationsPanel({ workflowId, hasTrigger, unsaved, onOpenExecution }: { workflowId: string; hasTrigger: boolean; unsaved: boolean; onOpenExecution: (executionId: string) => void }) {
  const { t, locale } = useI18n();
  const [draft, setDraft] = useState<string | null>(null);
  const [savedText, setSavedText] = useState("");
  const [rowCount, setRowCount] = useState(0);
  const [runs, setRuns] = useState<EvaluationRunSummary[]>([]);
  const [open, setOpen] = useState<(EvaluationRunSummary & { results: EvaluationResult[] }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fail = (reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason));
  const loadRuns = useCallback(() => workflowApi.evaluationRuns(workflowId).then((body) => setRuns(body.runs)).catch(fail), [workflowId]);

  useEffect(() => {
    let live = true;
    workflowApi.dataset(workflowId).then((body) => {
      if (!live) return;
      const text = body.rows.length ? JSON.stringify(body.rows, null, 2) : "";
      // A late answer never replaces what the user already typed.
      setDraft((current) => current ?? text);
      setSavedText(text);
      setRowCount(body.rows.length);
    }).catch((reason: unknown) => live && fail(reason));
    void loadRuns();
    return () => {
      live = false;
    };
  }, [workflowId, loadRuns]);

  const running = runs.find((run) => run.status === "running");
  // While a run is going, refresh the list (and the open run) every 1.5 s.
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      void loadRuns();
      if (open?.id === running.id) void workflowApi.evaluationRun(workflowId, running.id).then((body) => setOpen(body.run)).catch(() => undefined);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [running, open?.id, workflowId, loadRuns]);

  let parseError: string | null = null;
  if (draft && draft.trim()) {
    try {
      const parsed = JSON.parse(draft);
      if (!Array.isArray(parsed)) parseError = t("workflows.eval.notArray");
    } catch (reason) {
      parseError = reason instanceof Error ? reason.message : String(reason);
    }
  }
  const datasetDirty = (draft ?? "") !== savedText;

  const saveDataset = async () => {
    setError(null);
    try {
      const body = await workflowApi.saveDataset(workflowId, draft && draft.trim() ? JSON.parse(draft) : []);
      const text = body.rows.length ? JSON.stringify(body.rows, null, 2) : "";
      setDraft(text);
      setSavedText(text);
      setRowCount(body.rows.length);
      setNotice(t("workflows.eval.saved", { count: body.rows.length }));
    } catch (reason) {
      fail(reason);
    }
  };

  const start = async () => {
    setError(null);
    try {
      if (datasetDirty) await saveDataset();
      const { runId } = await workflowApi.startEvaluation(workflowId);
      await loadRuns();
      const body = await workflowApi.evaluationRun(workflowId, runId);
      setOpen(body.run);
    } catch (reason) {
      fail(reason);
    }
  };

  const metricNames = [...new Set(runs.flatMap((run) => Object.keys(run.metrics)))].sort((a, b) => (a === "success_rate" ? 1 : b === "success_rate" ? -1 : a.localeCompare(b)));
  return (
    <div className="wf-evaluations">
      {error && <p className="wf-banner wf-banner-error" role="alert">{error}</p>}
      {!hasTrigger && <p className="wf-banner wf-banner-warning">{t("workflows.eval.noTrigger")}</p>}
      {unsaved && <p className="wf-banner wf-banner-warning">{t("workflows.eval.unsaved")}</p>}
      <div className="wf-evaluations-grid">
        <section className="wf-card" aria-labelledby="wf-eval-dataset">
          <div className="wf-row">
            <h2 id="wf-eval-dataset">{t("workflows.eval.dataset")}</h2>
            <span className="wf-muted">{t("workflows.eval.rows", { count: rowCount })}</span>
            <span className="wf-spacer" />
            {notice && <span className="wf-muted" role="status">{notice}</span>}
            <button type="button" className="wf-btn wf-btn-sm" disabled={!datasetDirty || Boolean(parseError)} onClick={() => void saveDataset()}>{t("workflows.save")}</button>
          </div>
          <p className="wf-field-hint">{t("workflows.eval.datasetHint")}</p>
          <textarea className="wf-input wf-mono wf-eval-json" spellCheck={false} disabled={draft === null} aria-label={t("workflows.eval.dataset")} placeholder={EXAMPLE} value={draft ?? ""} onChange={(event) => {
            setDraft(event.target.value);
            setNotice(null);
          }} />
          {parseError && <p className="wf-field-error" role="alert">{parseError}</p>}
          <div className="wf-row">
            <button type="button" className="wf-btn wf-btn-primary" disabled={!hasTrigger || Boolean(parseError) || Boolean(running) || (!rowCount && !(draft ?? "").trim())} onClick={() => void start()}>
              {running ? <Spinner size={14} /> : <WfIcon name="play" size={14} />} {t("workflows.eval.run")}
            </button>
            {running && <button type="button" className="wf-btn" onClick={() => void workflowApi.cancelEvaluation(workflowId, running.id).then(loadRuns).catch(fail)}>{t("workflows.exec.stop")}</button>}
          </div>
        </section>

        <section className="wf-card" aria-labelledby="wf-eval-runs">
          <h2 id="wf-eval-runs">{t("workflows.eval.runs")}</h2>
          {runs.length === 0 ? <p className="wf-muted">{t("workflows.eval.noRuns")}</p> : (
            <div className="wf-table-wrap">
              <table className="wf-table">
                <thead>
                  <tr>
                    <th>{t("workflows.exec.started")}</th>
                    <th>{t("workflows.exec.status")}</th>
                    <th>{t("workflows.eval.rowsHead")}</th>
                    {metricNames.map((name) => <th key={name}>{name === "success_rate" ? t("workflows.eval.successRate") : name}</th>)}
                    <th>{t("workflows.exec.cost")}</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((run, index) => {
                    const previous = runs[index + 1];
                    return (
                      <tr key={run.id} className={open?.id === run.id ? "is-selected" : ""} onClick={() => void workflowApi.evaluationRun(workflowId, run.id).then((body) => setOpen(body.run)).catch(fail)} style={{ cursor: "pointer" }}>
                        <td><button type="button" className="wf-link-btn">{formatTime(run.createdAt, locale)}</button></td>
                        <td>{run.status === "running" ? <><Spinner size={12} /> {t("workflows.status.running")}</> : t(`workflows.eval.status.${run.status}`)}</td>
                        <td>{run.done}/{run.rowCount}{run.failed ? ` · ${t("workflows.eval.failedRows", { count: run.failed })}` : ""}</td>
                        {metricNames.map((name) => {
                          const value = run.metrics[name];
                          const before = previous?.metrics[name];
                          const delta = value !== undefined && before !== undefined ? Math.round((value - before) * 1000) / 1000 : 0;
                          return <td key={name}>{metricText(value)}{delta ? <span className={`wf-insight-trend ${delta > 0 ? "is-better" : "is-worse"}`}> {delta > 0 ? "▲" : "▼"}{Math.abs(delta)}</span> : null}</td>;
                        })}
                        <td>{formatCost(run.costUsd)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {open && (
        <section className="wf-card" aria-labelledby="wf-eval-detail">
          <div className="wf-row">
            <h2 id="wf-eval-detail">{t("workflows.eval.detail", { time: formatTime(open.createdAt, locale) })}</h2>
            <span className="wf-spacer" />
            {open.status !== "running" && <button type="button" className="wf-btn wf-btn-sm" onClick={() => void workflowApi.deleteEvaluationRun(workflowId, open.id).then(() => { setOpen(null); return loadRuns(); }).catch(fail)}><WfIcon name="trash" size={14} /> {t("workflows.exec.delete")}</button>}
            <button type="button" className="wf-icon-btn" aria-label={t("workflows.close")} onClick={() => setOpen(null)}><WfIcon name="x" size={14} /></button>
          </div>
          {open.errorMessage && <p className="wf-banner wf-banner-error">{open.errorMessage}</p>}
          <div className="wf-table-wrap">
            <table className="wf-table">
              <thead><tr><th>#</th><th>{t("workflows.exec.status")}</th><th>{t("workflows.eval.metrics")}</th><th>{t("workflows.eval.output")}</th><th /></tr></thead>
              <tbody>
                {open.results.map(({ executionId, ...result }) => (
                  <tr key={result.rowIndex}>
                    <td>{result.rowIndex + 1}</td>
                    <td>{t(`workflows.status.${result.status}`)}</td>
                    <td className="wf-mono">{Object.entries(result.metrics).map(([name, value]) => `${name} ${metricText(value)}`).join(" · ") || "–"}</td>
                    <td className="wf-eval-output">{result.errorMessage ?? result.output ?? "–"}</td>
                    <td>{executionId && <button type="button" className="wf-btn wf-btn-sm" onClick={() => onOpenExecution(executionId)}>{t("workflows.list.open")}</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
