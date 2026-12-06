// One custom provider in the Settings › Models list: its row, its model rows (click to open, Alt+Arrow or drag to
// move, Shift or Ctrl/Cmd to pick several), and the footer with + Model, A–Z and Select, or the selection's actions.

import type { ButtonHTMLAttributes, ReactNode, RefObject } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { ModelEntry, ProviderEntry } from "@/lib/models-settings/models-json";
import { modelSidebarLabel, modifierClickSelection } from "@/lib/models-settings/config";
import type { Selection } from "@/lib/models-settings/view-state";
import { ConfigSidebarItem, ConfigSidebarText } from "@/components/SettingsUi";

export function CustomProviderGroup({
  pName,
  pData,
  label,
  badge,
  selection,
  setSelection,
  modelSelection,
  modelDrop,
  modelRowKey,
  modelDragProps,
  selectAllModelsRef,
  saving,
  loadError,
  addModel,
  moveModel,
  sortModels,
  startModelSelection,
  exitModelSelection,
  toggleSelectedModel,
  selectAllModels,
  clearModelSelection,
  deleteSelectedModels,
}: {
  pName: string;
  pData: ProviderEntry;
  label: ReactNode;
  /** `12/40`: how many of the provider's models the selector shows. */
  badge: ReactNode;
  selection: Selection | null;
  setSelection: (selection: Selection) => void;
  modelSelection: { providerName: string; indices: Set<number> } | null;
  modelDrop: { providerName: string; index: number; after: boolean } | null;
  /** A stable key per model object, so a moved row stays mounted and keeps focus. */
  modelRowKey: (model: ModelEntry) => string;
  modelDragProps: (providerName: string, index: number, modelId: string) => ButtonHTMLAttributes<HTMLButtonElement>;
  selectAllModelsRef: RefObject<HTMLButtonElement | null>;
  saving: boolean;
  loadError: string | null;
  addModel: (providerName: string) => void;
  moveModel: (providerName: string, from: number, to: number) => void;
  sortModels: (providerName: string) => void;
  startModelSelection: (providerName: string, indices?: Iterable<number>, anchor?: number | null) => void;
  exitModelSelection: () => void;
  toggleSelectedModel: (providerName: string, index: number, shiftKey: boolean) => void;
  selectAllModels: (providerName: string) => void;
  clearModelSelection: () => void;
  deleteSelectedModels: (providerName: string) => void;
}) {
  const { t } = useI18n();
  const isProviderSelected = selection?.type === "provider" && selection.name === pName;
  const models = pData.models ?? [];
  const selecting = modelSelection?.providerName === pName;
  const selectedCount = selecting ? modelSelection.indices.size : 0;
    return (
      <div style={{ marginBottom: 2 }}>
        {/* Provider row */}
        <ConfigSidebarItem
          onClick={() => setSelection({ type: "provider", name: pName })}
          active={isProviderSelected}
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--text-dim)", flexShrink: 0 }}>
            <rect x="4" y="4" width="16" height="16" rx="2" /><rect x="9" y="9" width="6" height="6" />
            <line x1="9" y1="1" x2="9" y2="4" /><line x1="15" y1="1" x2="15" y2="4" />
            <line x1="9" y1="20" x2="9" y2="23" /><line x1="15" y1="20" x2="15" y2="23" />
            <line x1="20" y1="9" x2="23" y2="9" /><line x1="20" y1="14" x2="23" y2="14" />
            <line x1="1" y1="9" x2="4" y2="9" /><line x1="1" y1="14" x2="4" y2="14" />
          </svg>
          <ConfigSidebarText className="is-grow">
            {label}
          </ConfigSidebarText>
          {badge}
        </ConfigSidebarItem>

        {/* Model rows */}
        {models.map((m, i) => {
          const isModelSelected = selection?.type === "model" && selection.providerName === pName && selection.index === i;
          const isChecked = selecting && modelSelection.indices.has(i);
          const drop = modelDrop?.providerName === pName && modelDrop.index === i ? modelDrop : null;
          return (
            <ConfigSidebarItem
              key={modelRowKey(m)}
              active={!selecting && isModelSelected}
              aria-pressed={selecting ? isChecked : undefined}
              className={`models-sidebar-indented-item${isChecked ? " is-model-selected" : ""}`}
              style={drop ? { boxShadow: `inset 0 ${drop.after ? "-2px" : "2px"} 0 var(--accent)` } : undefined}
              aria-keyshortcuts={selecting ? undefined : "Alt+ArrowUp Alt+ArrowDown"}
              onClick={(event) => {
                if (selecting) {
                  // Toggle the row instead of opening the model detail.
                  event.preventDefault();
                  toggleSelectedModel(pName, i, event.shiftKey);
                  return;
                }
                const openModel = selection?.type === "model" && selection.providerName === pName
                  ? selection.index
                  : null;
                if (openModel !== null && (event.shiftKey || event.ctrlKey || event.metaKey)) {
                  // A modified click on a second row starts selection mode from the open model.
                  event.preventDefault();
                  startModelSelection(pName, modifierClickSelection(openModel, i, event.shiftKey), i);
                  return;
                }
                setSelection({ type: "model", providerName: pName, index: i });
              }}
              onKeyDown={(event) => {
                if (modelSelection || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                const direction = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : null;
                if (direction === null) return;
                event.preventDefault();
                moveModel(pName, i, i + direction);
              }}
              {...modelDragProps(pName, i, m.id)}
            >
              <ConfigSidebarText className="is-grow" style={{ color: m.id ? "var(--text-muted)" : "var(--text-dim)" }}>
                {modelSidebarLabel(m) || t("i18n.newModel")}
              </ConfigSidebarText>
              {isChecked && (
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ color: "var(--accent)", flexShrink: 0 }}>
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              )}
              {m.reasoning && (
                <span style={{ fontSize: 9, padding: "1px 4px", background: "rgba(99,102,241,0.12)", color: "rgba(99,102,241,0.8)", borderRadius: 3, flexShrink: 0 }}>T</span>
              )}
            </ConfigSidebarItem>
          );
        })}

        {/* Keyed apart, so the Select button unmounts instead of becoming Delete and keeping the focus. */}
        {selecting ? (
          <div key="selecting" className="models-sidebar-model-footer models-sidebar-selection-footer">
            <button
              type="button"
              ref={selectAllModelsRef}
              className="models-sidebar-selection-action is-grow"
              onClick={() => selectAllModels(pName)}
            >
              {t("models.selectAll")}
            </button>
            <button
              type="button"
              className="models-sidebar-selection-action"
              onClick={clearModelSelection}
            >
              {t("models.clearSelection")}
            </button>
            <button
              type="button"
              className="models-sidebar-selection-action is-danger"
              disabled={saving || loadError !== null || selectedCount === 0}
              onClick={() => deleteSelectedModels(pName)}
            >
              {t("models.deleteSelected", { count: selectedCount })}
            </button>
            <button
              type="button"
              className="models-sidebar-selection-action"
              onClick={exitModelSelection}
            >
              {t("models.done")}
            </button>
          </div>
        ) : (
          <div key="footer" className="models-sidebar-model-footer">
            <ConfigSidebarItem
              className="models-sidebar-indented-item models-sidebar-add-item"
              onClick={(e) => { e.stopPropagation(); addModel(pName); }}
            >
              <ConfigSidebarText>+ {t("i18n.model")}</ConfigSidebarText>
            </ConfigSidebarItem>
            <button
              type="button"
              className="models-sidebar-sort-button"
              aria-label={t("models.sortByName")}
              title={t("models.sortByName")}
              disabled={saving || loadError !== null || models.length < 2}
              onClick={() => sortModels(pName)}
            >
              A–Z
            </button>
            <button
              type="button"
              className="models-sidebar-select-button"
              disabled={saving || loadError !== null || models.length === 0}
              onClick={() => startModelSelection(pName)}
            >
              {t("models.select")}
            </button>
          </div>
        )}
      </div>
    );
}
