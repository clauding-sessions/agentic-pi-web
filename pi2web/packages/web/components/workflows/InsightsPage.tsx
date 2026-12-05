// [agentic-fork] Overview › Insights (plan §7, P6): runs, failure rate, run time and cost over a
// range, with the change against the range before; runs per day; cost per workflow and model; the
// most frequent errors. Read from GET /api/workflows/insights.

import { useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { workflowApi } from "@/lib/api/workflows";
import type { InsightsReport } from "@/lib/workflows/insights";
import { formatCost, formatDuration, formatTime } from "@/lib/workflows/client/format";
import { useWorkflows } from "./WorkflowsApp";

const RANGES = [
  { days: 1, key: "workflows.insights.range24h" },
  { days: 7, key: "workflows.insights.range7d" },
  { days: 30, key: "workflows.insights.range30d" },
  { days: 90, key: "workflows.insights.range90d" },
] as const;

function Trend({ now, before, invert, format }: { now: number; before: number; invert?: boolean; format: (value: number) => string }) {
  const { t } = useI18n();
  if (!before && !now) return null;
  const delta = now - before;
  if (!delta) return <span className="wf-insight-trend">{t("workflows.insights.same")}</span>;
  const better = invert ? delta < 0 : delta > 0;
  return (
    <span className={`wf-insight-trend ${better ? "is-better" : "is-worse"}`} title={t("workflows.insights.before", { value: format(before) })}>
      {delta > 0 ? "▲" : "▼"} {format(Math.abs(delta))}
    </span>
  );
}

function DayChart({ days }: { days: InsightsReport["days"] }) {
  const { t, locale } = useI18n();
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((day) => day.runs));
  const width = 640;
  const height = 160;
  const gap = 2;
  const bar = Math.max(2, (width - gap * (days.length - 1)) / Math.max(1, days.length));
  const label = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString(locale, { month: "short", day: "numeric" });
  const shown = hover === null ? undefined : days[hover];
  return (
    <figure className="wf-insight-chart">
      <figcaption className="wf-insight-chart-head">
        <span>{t("workflows.insights.runsPerDay")}</span>
        <span className="wf-muted" aria-live="polite">
          {shown ? `${label(shown.day)} · ${t("workflows.insights.runsCount", { count: shown.runs })} · ${t("workflows.insights.failedCount", { count: shown.failed })} · ${formatCost(shown.costUsd)}` : t("workflows.insights.max", { count: max })}
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={t("workflows.insights.runsPerDay")} onMouseLeave={() => setHover(null)}>
        <line x1={0} x2={width} y1={height} y2={height} className="wf-insight-axis" vectorEffect="non-scaling-stroke" />
        {days.map((day, index) => {
          const x = index * (bar + gap);
          const total = (day.runs / max) * (height - 4);
          const failed = (day.failed / max) * (height - 4);
          return (
            <g key={day.day} onMouseEnter={() => setHover(index)} onFocus={() => setHover(index)} tabIndex={0} aria-label={`${label(day.day)}: ${t("workflows.insights.runsCount", { count: day.runs })}, ${t("workflows.insights.failedCount", { count: day.failed })}`}>
              <rect x={x} y={0} width={bar} height={height} className="wf-insight-hit" />
              {day.runs > 0 && <rect x={x} y={height - total} width={bar} height={total} className={`wf-insight-bar${hover === index ? " is-hover" : ""}`} />}
              {day.failed > 0 && <rect x={x} y={height - failed} width={bar} height={failed} className="wf-insight-bar-failed" />}
            </g>
          );
        })}
      </svg>
      {days.length > 0 && (
        <div className="wf-insight-ticks"><span>{label(days[0].day)}</span>{days.length > 1 && <span>{label(days[days.length - 1].day)}</span>}</div>
      )}
      <p className="wf-insight-legend"><span className="wf-insight-swatch" /> {t("workflows.insights.runs")} <span className="wf-insight-swatch is-failed" /> {t("workflows.insights.failed")}</p>
    </figure>
  );
}

export function InsightsPage() {
  const { t, locale } = useI18n();
  const { navigate } = useWorkflows();
  const [days, setDays] = useState<number>(7);
  const [allWorkflows, setAllWorkflows] = useState(false);
  const [report, setReport] = useState<InsightsReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const range = useMemo(() => {
    const to = new Date();
    return { from: new Date(to.getTime() - days * 86_400_000).toISOString(), to: to.toISOString() };
  }, [days]);

  useEffect(() => {
    let live = true;
    workflowApi.insights(range)
      .then((body) => live && (setReport(body), setError(null)))
      .catch((reason: unknown) => live && setError(reason instanceof Error ? reason.message : String(reason)));
    return () => {
      live = false;
    };
  }, [range]);

  const percent = (value: number) => `${Math.round(value * 1000) / 10} %`;
  const totals = report?.totals;
  return (
    <div className="wf-page wf-insights-page">
      <header className="wf-page-head">
        <h1>{t("workflows.nav.insights")}</h1>
        <span className="wf-spacer" />
        <div className="wf-segmented" role="radiogroup" aria-label={t("workflows.insights.range")}>
          {RANGES.map((entry) => (
            <button key={entry.days} type="button" role="radio" aria-checked={days === entry.days} className={`wf-segment${days === entry.days ? " is-on" : ""}`} onClick={() => setDays(entry.days)}>{t(entry.key)}</button>
          ))}
        </div>
      </header>
      {error && <p className="wf-banner wf-banner-error" role="alert">{error}</p>}
      {!report || !totals ? <p className="wf-muted">{t("workflows.loading")}</p> : (
        <>
          <section className="wf-insight-tiles" aria-label={t("workflows.insights.summary")}>
            <div className="wf-card wf-insight-tile"><span className="wf-insight-label">{t("workflows.insights.runs")}</span><strong>{totals.runs.toLocaleString(locale)}</strong><Trend now={totals.runs} before={report.previous.runs} format={(value) => String(value)} /></div>
            <div className="wf-card wf-insight-tile"><span className="wf-insight-label">{t("workflows.insights.failureRate")}</span><strong>{percent(totals.failureRate)}</strong><Trend now={totals.failureRate} before={report.previous.failureRate} invert format={percent} /></div>
            <div className="wf-card wf-insight-tile"><span className="wf-insight-label">{t("workflows.insights.avgRuntime")}</span><strong>{formatDuration(totals.avgRuntimeMs)}</strong><span className="wf-muted">p95 {formatDuration(totals.p95RuntimeMs)}</span></div>
            <div className="wf-card wf-insight-tile"><span className="wf-insight-label">{t("workflows.insights.cost")}</span><strong>{formatCost(totals.costUsd)}</strong><Trend now={totals.costUsd} before={report.previous.costUsd} invert format={formatCost} /></div>
            <div className="wf-card wf-insight-tile"><span className="wf-insight-label">{t("workflows.insights.builder")}</span><strong>{formatCost(report.builder.costUsd)}</strong><span className="wf-muted">{t("workflows.insights.builderSessions", { count: report.builder.sessions })}</span></div>
          </section>
          {totals.runs === 0 ? <p className="wf-muted">{t("workflows.insights.empty")}</p> : (
            <>
              <section className="wf-card"><DayChart days={report.days} /></section>
              <div className="wf-insight-grid">
                <section className="wf-card" aria-labelledby="wf-ins-wf">
                  <h2 id="wf-ins-wf">{t("workflows.insights.byWorkflow")}</h2>
                  <div className="wf-table-wrap">
                    <table className="wf-table">
                      <thead><tr><th>{t("workflows.exec.workflow")}</th><th>{t("workflows.insights.runs")}</th><th>{t("workflows.insights.failed")}</th><th>{t("workflows.insights.avgRuntime")}</th><th>{t("workflows.insights.cost")}</th></tr></thead>
                      <tbody>
                        {(allWorkflows ? report.workflows : report.workflows.slice(0, 10)).map((entry) => (
                          <tr key={entry.workflowId}>
                            <td><a href={`/workflows/${encodeURIComponent(entry.workflowId)}/executions`} onClick={(event) => { event.preventDefault(); navigate(`/workflows/${encodeURIComponent(entry.workflowId)}/executions`); }}>{entry.name}</a></td>
                            <td>{entry.runs}</td><td>{entry.failed}</td><td>{formatDuration(entry.avgRuntimeMs)}</td><td>{formatCost(entry.costUsd)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {report.workflows.length > 10 && (
                    <button type="button" className="wf-link-btn" onClick={() => setAllWorkflows((value) => !value)}>
                      {allWorkflows ? t("workflows.insights.showTop") : t("workflows.insights.showAll", { count: report.workflows.length })}
                    </button>
                  )}
                </section>
                <section className="wf-card" aria-labelledby="wf-ins-model">
                  <h2 id="wf-ins-model">{t("workflows.insights.byModel")}</h2>
                  {report.models.length === 0 ? <p className="wf-muted">{t("workflows.insights.noAgents")}</p> : (
                    <div className="wf-table-wrap">
                      <table className="wf-table">
                        <thead><tr><th>{t("workflows.insights.model")}</th><th>{t("workflows.insights.agentRuns")}</th><th>{t("workflows.exec.tokens")}</th><th>{t("workflows.insights.cost")}</th></tr></thead>
                        <tbody>
                          {report.models.map((model) => (
                            <tr key={`${model.provider}/${model.modelId}`}><td className="wf-mono">{model.provider ? `${model.provider}/${model.modelId}` : t("workflows.node.defaultModel")}</td><td>{model.runs}</td><td>{model.tokens.toLocaleString(locale)}</td><td>{formatCost(model.costUsd)}</td></tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              </div>
              <section className="wf-card" aria-labelledby="wf-ins-err">
                <h2 id="wf-ins-err">{t("workflows.insights.topErrors")}</h2>
                {report.errors.length === 0 ? <p className="wf-muted">{t("workflows.insights.noErrors")}</p> : (
                  <div className="wf-table-wrap">
                    <table className="wf-table">
                      <thead><tr><th>{t("workflows.insights.error")}</th><th>{t("workflows.exec.workflow")}</th><th>{t("workflows.insights.count")}</th><th>{t("workflows.insights.last")}</th></tr></thead>
                      <tbody>
                        {report.errors.map((entry) => (
                          <tr key={`${entry.workflowId}:${entry.node ?? ""}:${entry.message}`}>
                            <td>{entry.node ? <strong>{entry.node}: </strong> : null}{entry.message}</td>
                            <td>{entry.workflowName}</td><td>{entry.count}</td><td>{formatTime(entry.lastAt, locale)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
}
