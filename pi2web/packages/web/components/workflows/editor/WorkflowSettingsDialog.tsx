"use client";

// [agentic-fork] Workflow settings (09-ui.md §8, 01 §2.2), grouped: general, execution, saved data,
// budget, notifications. Changes go into the editor's draft as one undo step and save with it.

import { useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { workflowApi, type WorkflowListItem } from "@/lib/workflows/client/api";
import type { WorkflowSettings } from "@/lib/workflows/types";

type Draft = WorkflowSettings;

function numberOrUndefined(text: string): number | undefined {
  if (text.trim() === "") return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

export function WorkflowSettingsDialog({ workflowId, settings, onClose, onApply }: { workflowId: string; settings: WorkflowSettings; onClose: () => void; onApply: (settings: WorkflowSettings) => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<Draft>(() => structuredClone(settings));
  const [workflows, setWorkflows] = useState<WorkflowListItem[]>([]);
  const zones = useMemo(() => workflowApi.timezones(), []);

  useEffect(() => {
    workflowApi.list().then((body) => setWorkflows(body.items.filter((item) => item.id !== workflowId))).catch(() => undefined);
  }, [workflowId]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K] | undefined) => setDraft((current) => {
    const next = { ...current };
    if (value === undefined || value === "") delete next[key];
    else next[key] = value;
    return next;
  });
  const setBudget = (key: "maxCostUsd" | "maxTokens", value: number | undefined) => setDraft((current) => {
    const budget = { ...(current.budget ?? {}) };
    if (value === undefined) delete budget[key];
    else budget[key] = value;
    const next: Draft = { ...current };
    if (Object.keys(budget).length) next.budget = budget;
    else delete next.budget;
    return next;
  });
  const errorTargets = workflows.filter((item) => item.triggerTypes.includes("pi.errorTrigger"));

  return (
    <div className="wf-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="wf-dialog wf-settings-dialog" role="dialog" aria-modal="true" aria-label={t("workflows.wfSettings.title")}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        }}>
        <h2>{t("workflows.wfSettings.title")}</h2>
        <fieldset className="wf-group">
          <legend className="wf-group-legend">{t("workflows.wfSettings.general")}</legend>
          <label className="wf-field">
            <span className="wf-field-label">{t("workflows.wfSettings.timezone")}</span>
            <input className="wf-input" list="wf-timezones" value={draft.timezone ?? ""} placeholder={t("workflows.wfSettings.timezoneDefault")} onChange={(event) => set("timezone", event.target.value.trim() || undefined)} />
            <datalist id="wf-timezones">{zones.map((zone) => <option key={zone} value={zone} />)}</datalist>
          </label>
          <label className="wf-field">
            <span className="wf-field-label">{t("workflows.wfSettings.errorWorkflow")}</span>
            <select className="wf-input" value={draft.errorWorkflow ?? ""} onChange={(event) => set("errorWorkflow", event.target.value || undefined)}>
              <option value="">{t("workflows.wfSettings.none")}</option>
              {errorTargets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              {draft.errorWorkflow && !errorTargets.some((item) => item.id === draft.errorWorkflow) && <option value={draft.errorWorkflow}>{draft.errorWorkflow}</option>}
            </select>
          </label>
          <label className="wf-field">
            <span className="wf-field-label">{t("workflows.wfSettings.callerPolicy")}</span>
            <select className="wf-input" value={draft.callerPolicy ?? "any"} onChange={(event) => set("callerPolicy", event.target.value === "any" ? undefined : "none")}>
              <option value="any">{t("workflows.wfSettings.callerAny")}</option>
              <option value="none">{t("workflows.wfSettings.callerNone")}</option>
            </select>
          </label>
        </fieldset>
        <fieldset className="wf-group">
          <legend className="wf-group-legend">{t("workflows.wfSettings.execution")}</legend>
          <label className="wf-field">
            <span className="wf-field-label">{t("workflows.wfSettings.timeout")}</span>
            <input className="wf-input" type="number" min={-1} max={86400} value={draft.executionTimeout ?? ""} placeholder="-1" onChange={(event) => set("executionTimeout", numberOrUndefined(event.target.value))} />
          </label>
          <label className="wf-field">
            <span className="wf-field-label">{t("workflows.wfSettings.concurrency")}</span>
            <input className="wf-input" type="number" min={1} max={32} value={draft.concurrency ?? ""} placeholder={t("workflows.wfSettings.globalLimit")} onChange={(event) => set("concurrency", numberOrUndefined(event.target.value))} />
          </label>
          <label className="wf-field">
            <span className="wf-field-label">{t("workflows.wfSettings.missedRuns")}</span>
            <select className="wf-input" value={draft.missedRuns ?? "runOnce"} onChange={(event) => set("missedRuns", event.target.value === "runOnce" ? undefined : event.target.value as Draft["missedRuns"])}>
              <option value="skip">{t("workflows.wfSettings.missedSkip")}</option>
              <option value="runOnce">{t("workflows.wfSettings.missedOnce")}</option>
              <option value="runAll">{t("workflows.wfSettings.missedAll")}</option>
            </select>
          </label>
          {draft.missedRuns === "runAll" && (
            <label className="wf-field">
              <span className="wf-field-label">{t("workflows.wfSettings.missedMax")}</span>
              <input className="wf-input" type="number" min={1} max={1000} value={draft.missedRunsMax ?? ""} placeholder="10" onChange={(event) => set("missedRunsMax", numberOrUndefined(event.target.value))} />
            </label>
          )}
          <label className="wf-setting-row">
            <span>{t("workflows.wfSettings.autoResume")}</span>
            <span className="wf-switch">
              <input type="checkbox" role="switch" checked={draft.autoResumeCrashed === true} onChange={(event) => set("autoResumeCrashed", event.target.checked || undefined)} />
              <span className="wf-switch-track" aria-hidden="true" />
            </span>
          </label>
        </fieldset>
        <fieldset className="wf-group">
          <legend className="wf-group-legend">{t("workflows.wfSettings.saveData")}</legend>
          {(["saveDataSuccessExecution", "saveDataErrorExecution"] as const).map((key) => (
            <label key={key} className="wf-setting-row">
              <span>{t(`workflows.wfSettings.${key}`)}</span>
              <span className="wf-switch">
                <input type="checkbox" role="switch" checked={(draft[key] ?? "all") === "all"} onChange={(event) => set(key, event.target.checked ? undefined : "none")} />
                <span className="wf-switch-track" aria-hidden="true" />
              </span>
            </label>
          ))}
          {(["saveManualExecutions", "saveExecutionProgress"] as const).map((key) => (
            <label key={key} className="wf-setting-row">
              <span>{t(`workflows.wfSettings.${key}`)}</span>
              <span className="wf-switch">
                <input type="checkbox" role="switch" checked={draft[key] !== false} onChange={(event) => set(key, event.target.checked ? undefined : false)} />
                <span className="wf-switch-track" aria-hidden="true" />
              </span>
            </label>
          ))}
        </fieldset>
        <fieldset className="wf-group">
          <legend className="wf-group-legend">{t("workflows.wfSettings.budget")}</legend>
          <div className="wf-row">
            <label className="wf-field">
              <span className="wf-field-label">{t("workflows.wfSettings.maxCost")}</span>
              <input className="wf-input" type="number" min={0} step={0.01} value={draft.budget?.maxCostUsd ?? ""} onChange={(event) => setBudget("maxCostUsd", numberOrUndefined(event.target.value))} />
            </label>
            <label className="wf-field">
              <span className="wf-field-label">{t("workflows.wfSettings.maxTokens")}</span>
              <input className="wf-input" type="number" min={0} step={1000} value={draft.budget?.maxTokens ?? ""} onChange={(event) => setBudget("maxTokens", numberOrUndefined(event.target.value))} />
            </label>
          </div>
        </fieldset>
        <fieldset className="wf-group">
          <legend className="wf-group-legend">{t("workflows.wfSettings.notify")}</legend>
          <div className="wf-seg" role="radiogroup" aria-label={t("workflows.wfSettings.notify")}>
            {(["never", "onError", "always"] as const).map((value) => (
              <button key={value} type="button" role="radio" aria-checked={(draft.notify ?? "onError") === value} className={(draft.notify ?? "onError") === value ? "is-on" : ""}
                onClick={() => set("notify", value === "onError" ? undefined : value)}>
                {t(`workflows.wfSettings.notify.${value}`)}
              </button>
            ))}
          </div>
        </fieldset>
        <div className="wf-row wf-dialog-actions">
          <button type="button" className="wf-btn" onClick={onClose}>{t("workflows.cancel")}</button>
          <button type="button" className="wf-btn wf-btn-primary" onClick={() => onApply(draft)}>{t("workflows.wfSettings.apply")}</button>
        </div>
      </div>
    </div>
  );
}
