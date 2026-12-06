// A model's advanced settings in Settings › Models (components/models/ModelDetail.tsx), folded under a one-line
// summary: base URL and API overrides, headers, the image size limit, and the reasoning compatibility switches.

import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { DEFAULT_IMAGE_MAX_BYTES, formatImageBytes, imageMaxBytes, parseImageMaxBytes, withImageMaxBytes } from "@pi2web/shared/model-image-limits";
import { setCompatBool, setCompatFlag } from "@/lib/models-settings/config";
import { ConfigField } from "@/components/SettingsUi";
import type { ModelEntry, ProviderEntry } from "@/lib/models-settings/models-json";
import { effectiveCompat, hasDeepseekCompat, setDeepseekCompat } from "@/lib/models-settings/compat";
import { Check, NumInput, SectionTitle, Select, TextInput } from "./ModelsInputs";
import { API_OPTIONS } from "./ProviderDetail";
import { ThinkingLevelMapEditor } from "./ThinkingLevelMapEditor";
import { HeaderListEditor } from "./HeaderListEditor";

export function ModelAdvancedSettings({ provider, model, onChange }: {
  provider: ProviderEntry;
  model: ModelEntry;
  onChange: (m: ModelEntry) => void;
}) {
  const { t } = useI18n();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const set = <K extends keyof ModelEntry>(k: K, v: ModelEntry[K]) => onChange({ ...model, [k]: v });
  const remainingCompatKeys = new Set(Object.keys(model.compat ?? {}));
  let compatibilityOverrideCount = 0;
  if (hasDeepseekCompat(model)) {
    compatibilityOverrideCount += 1;
    remainingCompatKeys.delete("thinkingFormat");
    remainingCompatKeys.delete("requiresReasoningContentOnAssistantMessages");
  }
  if (Object.prototype.hasOwnProperty.call(model.compat ?? {}, "supportsDeveloperRole")) {
    compatibilityOverrideCount += 1;
    remainingCompatKeys.delete("supportsDeveloperRole");
  }
  compatibilityOverrideCount += remainingCompatKeys.size;
  const imageLimit = imageMaxBytes(model);
  const parsedImageLimit = parseImageMaxBytes(imageLimit);
  const advancedSummaryParts = [
    model.baseUrl ? t("models.baseUrlOverride") : null,
    model.api ? `API: ${model.api}` : null,
    Object.keys(model.headers ?? {}).length
      ? t("models.headersSummary", { count: Object.keys(model.headers ?? {}).length })
      : null,
    compatibilityOverrideCount
      ? t("models.compatSummary", { count: compatibilityOverrideCount })
      : null,
    Object.keys(model.thinkingLevelMap ?? {}).length
      ? t("models.thinkingSummary", { count: Object.keys(model.thinkingLevelMap ?? {}).length })
      : null,
    parsedImageLimit !== undefined
      ? t("models.imageMaxBytesSummary", { size: formatImageBytes(parsedImageLimit) })
      : null,
  ].filter((part): part is string => Boolean(part));
  const advancedSummary = advancedSummaryParts.length
    ? advancedSummaryParts.join(" · ")
    : t("models.providerDefaults");

  return (
    <section style={{ borderTop: "1px solid var(--border)", paddingTop: 4 }}>
      <button
        type="button"
        onClick={() => setAdvancedOpen((open) => !open)}
        aria-expanded={advancedOpen}
        aria-controls="model-advanced-settings"
        style={{
          width: "100%", minHeight: 48, padding: "8px 0", border: "none", background: "transparent",
          display: "grid", gridTemplateColumns: "minmax(0, 1fr) 18px", alignItems: "center", gap: 10,
          color: "var(--text)", cursor: "pointer", textAlign: "left",
        }}
      >
        <span style={{ minWidth: 0 }}>
          <span style={{ display: "block", fontSize: 11, fontWeight: 600 }}>{t("models.advancedSettings")}</span>
          <span style={{ display: "block", marginTop: 3, color: "var(--text-dim)", fontSize: 10, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {advancedSummary}
          </span>
        </span>
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          style={{ color: "var(--text-dim)", transform: advancedOpen ? "rotate(180deg)" : "none", transition: "transform 0.15s ease" }}
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {advancedOpen && (
        <div id="model-advanced-settings" style={{ display: "flex", flexDirection: "column", gap: 14, padding: "4px 0 16px" }}>
          <ConfigField label={t("models.baseUrlOverride")}>
            <TextInput value={model.baseUrl ?? ""} onChange={(v) => set("baseUrl", v.trim() || undefined)}
              placeholder={provider.baseUrl ?? t("models.providerDefaults")} inputMode="url" mono />
          </ConfigField>

          <ConfigField label={t("models.apiOverride")}>
            <Select value={model.api ?? ""} onChange={(v) => set("api", v || undefined)} options={API_OPTIONS} />
          </ConfigField>

          <ConfigField label={t("models.headers")}>
            <HeaderListEditor
              headers={model.headers}
              onChange={(headers) => set("headers", headers)}
            />
            <span style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>
              {t("models.headersHelp")}
            </span>
          </ConfigField>

          {(model.input?.includes("image") || imageLimit !== undefined) && (
            <ConfigField label={t("models.imageMaxBytes")}>
              <NumInput
                value={imageLimit === undefined ? "" : String(imageLimit)}
                onChange={(v) => onChange(withImageMaxBytes(model, v.trim() || undefined))}
                placeholder={String(DEFAULT_IMAGE_MAX_BYTES)}
                invalid={parsedImageLimit === undefined && imageLimit !== undefined}
              />
              <span style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>
                {parsedImageLimit !== undefined && `${formatImageBytes(parsedImageLimit)} · `}
                {t("models.imageMaxBytesHelp", { size: formatImageBytes(DEFAULT_IMAGE_MAX_BYTES) })}
              </span>
              <code style={{ fontSize: 10, color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
                inputLimits.images.resize.maxBytes
              </code>
            </ConfigField>
          )}

          {model.reasoning && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <SectionTitle>{t("models.compatibility")}</SectionTitle>
              <Check
                label={t("models.deepSeekThinkingCompat")}
                checked={hasDeepseekCompat(model)}
                onChange={(v) => onChange(setDeepseekCompat(model, v))}
              />
              <Check
                label={t("models.developerRole")}
                checked={effectiveCompat(provider, model)["supportsDeveloperRole"] !== false}
                onChange={(v) => onChange(setCompatBool(model, "supportsDeveloperRole", v))}
              />
              {(model.api ?? provider.api) === "anthropic-messages" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                  <Check
                    label={t("models.adaptiveThinking")}
                    checked={effectiveCompat(provider, model)["forceAdaptiveThinking"] === true}
                    onChange={(v) => onChange(setCompatFlag(model, "forceAdaptiveThinking", v, provider.compat?.["forceAdaptiveThinking"] === true))}
                  />
                  <code style={{ fontSize: 10, color: "var(--text-dim)", fontFamily: "var(--font-mono)", paddingLeft: 19 }}>
                    compat.forceAdaptiveThinking
                  </code>
                </div>
              )}
              <div style={{ marginTop: 4 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 8 }}>
                  <SectionTitle>{t("models.thinkingLevelMap")}</SectionTitle>
                  {model.thinkingLevelMap && (
                    <button
                      type="button"
                      onClick={() => set("thinkingLevelMap", undefined)}
                      style={{ fontSize: 10, padding: "2px 5px", background: "none", border: "none", color: "var(--text-dim)", cursor: "pointer" }}
                    >
                      {t("models.clearAll")}
                    </button>
                  )}
                </div>
                <ThinkingLevelMapEditor
                  value={model.thinkingLevelMap}
                  onChange={(v) => set("thinkingLevelMap", v)}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
