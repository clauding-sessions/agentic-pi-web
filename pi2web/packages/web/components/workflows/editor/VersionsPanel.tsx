// [agentic-fork] Editor menu ⋯ › Versions (09 §9): the saved versions with their source; picking one
// shows it read-only on the canvas with the differences to the current state (like the builder's
// preview); "Compare with" picks another version as the base instead of the current state; Restore
// saves the picked version as a new version (source `restore`).

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { workflowApi } from "@/lib/workflows/client/api";
import { formatTime } from "@/lib/workflows/client/format";
import { Spinner, WfIcon } from "../icons";

export interface VersionEntry {
  versionId: string;
  createdAt: string;
  source: string;
  nodeCount: number;
}

const SOURCE_ICON: Record<string, string> = { editor: "pencil", autosave: "history", builder: "sparkles", import: "file", restore: "undo", external: "external" };

export function VersionsPanel({ workflowId, currentVersionId, selected, baseId, onSelect, onBase, onClose }: {
  workflowId: string;
  currentVersionId: string;
  selected: string | null;
  /** The version the picked one is compared with; null: the editor's current state. */
  baseId: string | null;
  onSelect: (versionId: string | null) => void;
  onBase: (versionId: string | null) => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const [items, setItems] = useState<VersionEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    workflowApi.versions(workflowId).then(({ items: list }) => setItems(list)).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, [workflowId, currentVersionId]);
  return (
    <aside className="wf-panel wf-versions" aria-label={t("workflows.versions.title")}>
      <div className="wf-panel-head">
        <h2>{t("workflows.versions.title")}</h2>
        <span className="wf-spacer" />
        <button type="button" className="wf-icon-btn" aria-label={t("workflows.close")} onClick={onClose}><WfIcon name="x" size={16} /></button>
      </div>
      {error && <p className="wf-banner wf-banner-error" role="alert">{error}</p>}
      {items && selected && (
        <label className="wf-field wf-versions-base">
          <span className="wf-field-label">{t("workflows.versions.compareWith")}</span>
          <select className="wf-input" value={baseId ?? ""} onChange={(event) => onBase(event.target.value || null)}>
            <option value="">{t("workflows.versions.currentState")}</option>
            {items.filter((entry) => entry.versionId !== selected).map((entry) => (
              <option key={entry.versionId} value={entry.versionId}>{formatTime(entry.createdAt, locale)} · {t(`workflows.versions.source.${entry.source}`)}</option>
            ))}
          </select>
        </label>
      )}
      {!items ? <p className="wf-muted wf-data-empty"><Spinner size={14} /></p> : (
        <ul className="wf-versions-list">
          {items.map((entry) => (
            <li key={entry.versionId}>
              <button type="button" className={`wf-versions-row${selected === entry.versionId ? " is-on" : ""}`} aria-pressed={selected === entry.versionId} onClick={() => onSelect(entry.versionId === currentVersionId ? null : entry.versionId)}>
                <WfIcon name={SOURCE_ICON[entry.source] ?? "history"} size={14} />
                <span className="wf-versions-time">{formatTime(entry.createdAt, locale)}</span>
                <span className="wf-muted">{t(`workflows.versions.source.${entry.source}`)}</span>
                <span className="wf-spacer" />
                {entry.versionId === currentVersionId ? <span className="wf-badge">{t("workflows.versions.current")}</span> : <span className="wf-muted">{t("workflows.versions.nodes", { count: entry.nodeCount })}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
