// A model's specs in Settings › Models (components/models/ModelDetail.tsx): context window, output limit and the
// cost per million tokens, shown or edited as a draft that is saved only once all four costs are filled in.

import { useI18n } from "@/hooks/useI18n";
import { hasModelCostDraftValue, type ModelCostDraft, type ModelCostKey, parseCompleteModelCost } from "@/lib/models-settings/config";
import { ConfigField } from "@/components/SettingsUi";
import type { ModelEntry } from "@/lib/models-settings/models-json";
import { NumInput, SectionTitle } from "./ModelsInputs";

export function ModelSpecs({ model, onChange, costEditing, costDraft, onCostChange, onToggleCostEditing }: {
  model: ModelEntry;
  onChange: (m: ModelEntry) => void;
  costEditing: boolean;
  costDraft: ModelCostDraft;
  onCostChange: (key: ModelCostKey, value: string) => void;
  onToggleCostEditing: () => void;
}) {
  const { t } = useI18n();
  const set = <K extends keyof ModelEntry>(k: K, v: ModelEntry[K]) => onChange({ ...model, [k]: v });
  const costFields = [
    { key: "input", label: t("models.costInput") },
    { key: "output", label: t("models.costOutput") },
    { key: "cacheRead", label: t("models.costCacheRead") },
    { key: "cacheWrite", label: t("models.costCacheWrite") },
  ] as const;
  const formatCost = (key: ModelCostKey): string => {
    const value = model.cost?.[key];
    return value === undefined ? t("models.notProvided") : `$${String(value)}`;
  };
  return (
    <section>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <SectionTitle>{t("models.modelSpecs")}</SectionTitle>
        <button
          type="button"
          onClick={onToggleCostEditing}
          aria-expanded={costEditing}
          style={{ padding: "2px 4px", border: "none", background: "transparent", color: "var(--accent)", cursor: "pointer", fontSize: 10 }}
        >
          {costEditing ? t("models.finishEditingCosts") : t("models.editCosts")}
        </button>
      </div>

      <div style={{ marginTop: 10, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 10 }}>
        <ConfigField label={t("models.contextWindow")}>
          <NumInput value={model.contextWindow !== undefined ? String(model.contextWindow) : ""}
            onChange={(v) => set("contextWindow", v ? parseInt(v) : undefined)} placeholder="128000" />
        </ConfigField>
        <ConfigField label={t("models.maxOutputTokens")}>
          <NumInput value={model.maxTokens !== undefined ? String(model.maxTokens) : ""}
            onChange={(v) => set("maxTokens", v ? parseInt(v) : undefined)} placeholder="16384" />
        </ConfigField>
      </div>

      <div style={{ marginTop: 16 }}>
        <div style={{ fontSize: 10, color: "var(--text-dim)", fontWeight: 600, textTransform: "uppercase" }}>
          {t("models.costPerMillion")}
        </div>
        {costEditing ? (
          <div style={{ marginTop: 8, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: 8 }}>
            {costFields.map(({ key, label }) => (
              <ConfigField key={key} label={label}>
                <NumInput value={costDraft[key]} onChange={(v) => onCostChange(key, v)} placeholder="0" />
              </ConfigField>
            ))}
            {hasModelCostDraftValue(costDraft) && !parseCompleteModelCost(costDraft) && (
              <div aria-live="polite" style={{ gridColumn: "1 / -1", color: "var(--warning)", fontSize: 10 }}>
                {t("models.costAllRequired")}
              </div>
            )}
          </div>
        ) : (
          <div style={{ marginTop: 8, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(105px, 1fr))", gap: "8px 16px" }}>
            {costFields.map(({ key, label }) => {
              const missing = model.cost?.[key] === undefined;
              return (
                <div key={key} style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 10, color: "var(--text-dim)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{label}</div>
                  <div style={{ marginTop: 3, color: missing ? "var(--text-dim)" : "var(--text)", fontSize: 12, fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" }}>
                    {formatCost(key)}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
