// [agentic-fork] The Settings tab of the Node Details View: how a node runs (always output data, once, retries) and its notes.

import { useI18n } from "@/hooks/useI18n";
import type { NodePatch } from "@/lib/workflows/client/editor-ops";
import type { WorkflowNode } from "@/lib/workflows/types";

export function NodeSettings({ node, readOnly, onSettings }: { node: WorkflowNode; readOnly?: boolean; onSettings?: (patch: NodePatch, coalesceKey?: string) => void }) {
  const { t } = useI18n();
  const set = (patch: NodePatch, key?: string) => onSettings?.(patch, key ? `${node.id}:settings.${key}` : undefined);
  const toggle = (key: "alwaysOutputData" | "executeOnce" | "retryOnFail" | "notesInFlow", label: string) => (
    <label className="wf-setting-row">
      <span>{label}</span>
      <span className="wf-switch">
        <input type="checkbox" role="switch" checked={node[key] === true} disabled={readOnly} onChange={(event) => set({ [key]: event.target.checked || undefined })} />
        <span className="wf-switch-track" aria-hidden="true" />
      </span>
    </label>
  );
  return (
    <div className="wf-form">
      {toggle("alwaysOutputData", t("workflows.settings.alwaysOutputData"))}
      {toggle("executeOnce", t("workflows.settings.executeOnce"))}
      {toggle("retryOnFail", t("workflows.settings.retryOnFail"))}
      {node.retryOnFail && (
        <div className="wf-row wf-indent">
          <label className="wf-field">
            <span className="wf-field-label">{t("workflows.settings.maxTries")}</span>
            <input className="wf-input" type="number" min={1} max={10} value={node.maxTries ?? 3} readOnly={readOnly} onChange={(event) => set({ maxTries: Number(event.target.value) || 3 }, "maxTries")} />
          </label>
          <label className="wf-field">
            <span className="wf-field-label">{t("workflows.settings.waitBetweenTries")}</span>
            <input className="wf-input" type="number" min={0} max={300000} step={100} value={node.waitBetweenTries ?? 1000} readOnly={readOnly} onChange={(event) => set({ waitBetweenTries: Number(event.target.value) || 0 }, "wait")} />
          </label>
        </div>
      )}
      <label className="wf-field">
        <span className="wf-field-label">{t("workflows.settings.onError")}</span>
        <select className="wf-input" value={node.onError ?? "stopWorkflow"} disabled={readOnly} onChange={(event) => set({ onError: event.target.value === "stopWorkflow" ? undefined : event.target.value as NodePatch["onError"] })}>
          <option value="stopWorkflow">{t("workflows.settings.onError.stop")}</option>
          <option value="continueRegularOutput">{t("workflows.settings.onError.continue")}</option>
          <option value="continueErrorOutput">{t("workflows.settings.onError.errorOutput")}</option>
        </select>
      </label>
      <label className="wf-field">
        <span className="wf-field-label">{t("workflows.settings.notes")}</span>
        <textarea className="wf-input" rows={3} value={node.notes ?? ""} readOnly={readOnly} onChange={(event) => set({ notes: event.target.value || undefined }, "notes")} />
      </label>
      {toggle("notesInFlow", t("workflows.settings.notesInFlow"))}
    </div>
  );
}
