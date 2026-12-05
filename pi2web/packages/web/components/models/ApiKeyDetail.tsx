// A provider pi reads an API key for in Settings › Models: the stored key, and its models.

import { LLAMA_CPP_PROVIDER_ID } from "@pi2web/shared/provider-listing";
import { useCallback, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { ModelContextSettings } from "@/components/ModelContextWindow";
import { ConfigButton } from "@/components/settings-ui/ConfigControls";
import { ConfigDetailActions, ConfigDetailHeader, ConfigDetailHeaderInfo } from "@/components/SettingsUi";
import type { EnabledModelsController } from "@/hooks/models-settings/useEnabledModels";
import { EnabledModelsSection } from "@/components/EnabledModelsSection";
import { ProviderUsageSummary } from "@/components/ProviderUsageSummary";
import { type ApiKeyProvider, removeApiKey, saveApiKey } from "@/lib/api/auth";
import { inputStyle, SecretTextInput, SectionTitle } from "./ModelsInputs";

// pi's default router address (`/login llama.cpp`, docs/llama-cpp.md).
const DEFAULT_LLAMA_ROUTER_URL = "http://127.0.0.1:8080";

export function ApiKeyDetail({ provider, onRefresh, enabledModels, contextSettings }: {
  provider: ApiKeyProvider; onRefresh: () => void; enabledModels: EnabledModelsController;
  contextSettings: ModelContextSettings;
}) {
  const llama = provider.id === LLAMA_CPP_PROVIDER_ID;
  const [serverUrl, setServerUrl] = useState(llama && !provider.configured ? DEFAULT_LLAMA_ROUTER_URL : "");
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedOk, setSavedOk] = useState(false);
  const { t } = useI18n();
  const canSave = Boolean(llama ? serverUrl.trim() : apiKey.trim());
  const hasStoredKey = provider.configured || Boolean(provider.unresolved);
  const statusColor = provider.configured ? "var(--success)" : provider.unresolved ? "var(--danger)" : undefined;

  async function handleSave() {
    if (!canSave || saving) return;
    setSaving(true);
    setError(null);
    setSavedOk(false);
    try {
      const { ok, status, data: d } = await saveApiKey(provider.id, { apiKey: apiKey.trim(), ...(llama ? { serverUrl: serverUrl.trim() } : {}) });
      if (!ok || d.error) {
        setError(d.error ?? `HTTP ${status}`);
      } else {
        setApiKey("");
        if (llama) {
          setServerUrl("");
          enabledModels.refresh();
          if (!d.catalog?.completed) setError(t(d.catalog?.reason === "offline" ? "models.catalogOffline" : "models.catalogUnreachable"));
        }
        setSavedOk(true);
        setTimeout(() => setSavedOk(false), 2000);
        onRefresh();
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  const handleRemove = useCallback(async () => {
    setRemoving(true);
    setError(null);
    try {
      const { ok, status, data: d } = await removeApiKey(provider.id);
      if (!ok || d.error) setError(d.error ?? `HTTP ${status}`);
      else onRefresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setRemoving(false);
    }
  }, [provider.id, onRefresh]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <ConfigDetailHeader>
        <ConfigDetailHeaderInfo>
          <SectionTitle>{llama ? provider.displayName : "API Key"}</SectionTitle>
        </ConfigDetailHeaderInfo>
        <ConfigDetailActions>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ width: 7, height: 7, borderRadius: "50%", background: statusColor ?? "var(--border)", display: "inline-block" }} />
            <span style={{ fontSize: 11, color: statusColor ?? "var(--text-dim)" }}>
               {provider.configured ? t("i18n.configured") : provider.unresolved ? t("models.storedKeyUnresolved") : t("i18n.notConfigured")}
            </span>
          </div>
          {hasStoredKey && (
            <ConfigButton
              variant="danger"
              size="small"
              onClick={handleRemove}
              disabled={removing}
            >
               {removing ? t("i18n.removing") : t("i18n.disconnect")}
            </ConfigButton>
          )}
        </ConfigDetailActions>
      </ConfigDetailHeader>

      {llama && (
        <label style={{ display: "grid", gap: 6 }}>
          {t("models.llamaRouterUrl")}
          <input type="url" style={inputStyle} value={serverUrl} placeholder={DEFAULT_LLAMA_ROUTER_URL}
            onChange={(event) => setServerUrl(event.target.value)} spellCheck={false} />
        </label>
      )}
      {!llama && !hasStoredKey && (
        <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
          {provider.modelCount === 1
            ? t("models.apiKeyEnableOne", { provider: provider.displayName })
            : t("models.apiKeyEnable", { provider: provider.displayName, count: provider.modelCount })}
        </p>
      )}

      <div style={{ display: "flex", gap: 6 }}>
        <SecretTextInput
          value={apiKey}
          onChange={setApiKey}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") handleSave();
          }}
          enterKeyHint="done"
          placeholder={llama ? t("models.optionalApiKey") : hasStoredKey ? t("models.replaceApiKey") : "sk-…"}
          style={{ flex: 1 }}
          autoComplete="off"
          spellCheck={false}
          mono
        />
        <button
          onClick={handleSave}
          disabled={saving || !canSave || savedOk}
          style={{
            padding: "6px 12px",
            background: savedOk ? "var(--success)" : canSave ? "var(--accent)" : "var(--bg-panel)",
            border: "none", borderRadius: 5,
            color: savedOk ? "var(--success-contrast)" : canSave ? "var(--accent-contrast)" : "var(--text-dim)",
            cursor: (saving || !canSave || savedOk) ? "not-allowed" : "pointer",
            fontSize: 12, fontWeight: 600, flexShrink: 0,
            display: "flex", alignItems: "center", gap: 5,
          }}
        >
          {savedOk && (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          )}
           {savedOk ? t("i18n.saved") : saving ? t("i18n.saving") : t("i18n.save")}
        </button>
      </div>

      {error && <p style={{ margin: 0, fontSize: 12, color: "var(--danger)" }}>{error}</p>}

      <ProviderUsageSummary providerId={provider.id} enabled={provider.configured} />

      {provider.configured && (
        <EnabledModelsSection
          providerId={provider.id}
          controller={enabledModels}
          contextSettings={contextSettings}
          emptyCatalogHint={llama ? t("models.llamaEmptyCatalog") : undefined}
        />
      )}
    </div>
  );
}
