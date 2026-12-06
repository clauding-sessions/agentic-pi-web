import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useAuthProviders } from "@/hooks/models-settings/useAuthProviders";
import { useModelMultiSelect } from "@/hooks/models-settings/useModelMultiSelect";
import { useModelsDraft } from "@/hooks/models-settings/useModelsDraft";
import type { ProviderEntry } from "@/lib/models-settings/models-json";
import { providerBadgeLabel } from "@/lib/models-settings/enabled-models-view";
import { providerRuntimeName, providerSidebarLabel } from "@/lib/models-settings/config";
import { isOverridesOnly } from "@/lib/models-settings/view-state";
import type { ModelContextSettings } from "./ModelContextWindow";
import {
  ConfigDetail,
  ConfigDetailStack,
  ConfigEmptyState,
  ConfigFooter,
  ConfigListAction,
  ConfigPanelShell,
  ConfigSidebar,
  ConfigSidebarItem,
  ConfigSidebarList,
  ConfigSidebarText,
  ConfigSplitView,
} from "./SettingsUi";
import { ConfigButton } from "./settings-ui/ConfigControls";
import { useConfigDetailNavigation } from "@/hooks/useConfigDetailNavigation";
import { EnabledModelsBanner } from "./models/EnabledModelsSwitches";
import { useEnabledModels } from "@/hooks/models-settings/useEnabledModels";
import { ProviderIcon } from "./ProviderIcon";
import { AddProviderPicker } from "./models/AddProviderPicker";
import { ApiKeyDetail } from "./models/ApiKeyDetail";
import { CustomProviderGroup } from "./models/CustomProviderGroup";
import { ModelDetail } from "./models/ModelDetail";
import { OAuthDetail } from "./models/OAuthDetail";
import { ProviderDetail } from "./models/ProviderDetail";

/**
 * Settings › Models: pi's managed providers (a login or an API key) and the custom providers of
 * ~/.pi/agent/models.json, edited as a draft that Save writes as a whole (hooks/models-settings/useModelsDraft.ts).
 * The enabledModels switches are pi's settings, not models.json, and apply at once.
 */
export function ModelsConfig({ onClose, embedded = false, cwd = null }: {
  onClose: () => void; embedded?: boolean; cwd?: string | null;
}) {
  const { t } = useI18n();
  const { openDetail, closeDetail } = useConfigDetailNavigation();
  // `enabledModels` lives in pi's settings, not models.json, so these switches
  // apply immediately instead of waiting for this panel's Save button.
  const enabledModels = useEnabledModels(cwd);
  const [pickerOpen, setPickerOpen] = useState(false);
  const { oauthProviders, apiKeyProviders, providerNames, authListed, refreshAuthProviders } = useAuthProviders();
  const draft = useModelsDraft({
    t,
    closeDetail,
    resyncEnabledModels: enabledModels.resync,
    oauthProviders,
    apiKeyProviders,
    refreshAuthProviders,
  });
  const { config, loading, saving, saveError, loadError, savedOk, selection, setSelection, savedNames, providerNameDraft, setProviderNameDraft } = draft;
  const multi = useModelMultiSelect(draft);

  const contextSettings = (providerId: string): ModelContextSettings => ({
    overrides: config.providers?.[providerId]?.modelOverrides,
    disabled: loading || saving || loadError !== null,
    onChange: (modelId, value) => draft.setContextWindow(providerId, modelId, value),
  });

  const providers = Object.entries(config.providers ?? {}).filter(([id, entry]) => {
    if (!isOverridesOnly(entry) || savedNames.has(id)) return true;
    const managed = oauthProviders.some((provider) => provider.id === id) || apiKeyProviders.some((provider) => provider.id === id);
    return authListed && !managed;
  });
  const customProviderLabel = (providerId: string, entry: ProviderEntry) => providerSidebarLabel(
    providerId,
    entry,
    providerRuntimeName(
      providerNames[providerId] ?? enabledModels.view?.providers.find((provider) => provider.id === providerId)?.name,
      savedNames.get(providerId),
    ),
  );
  // `12/40` next to a provider makes a narrowed selector visible at a glance.
  const scopeBadge = (providerId: string) => {
    const label = providerBadgeLabel(enabledModels.view, providerId);
    return label ? <span className="models-sidebar-badge">{label}</span> : null;
  };
  const activeOAuth = oauthProviders.filter((p) => p.loggedIn);
  // An unresolved stored key still owns its provider, so it is listed with the configured ones.
  const activeApiKey = apiKeyProviders.filter((p) => p.configured || p.unresolved);

  // Resolve current detail
  const detailContent = (() => {
    if (!selection) return null;
    if (selection.type === "oauth") {
      const p = oauthProviders.find((p) => p.id === selection.providerId);
      if (!p) return null;
      return <OAuthDetail key={p.id} provider={p} onRefresh={refreshAuthProviders} enabledModels={enabledModels} contextSettings={contextSettings(p.id)} />;
    }
    if (selection.type === "apikey") {
      const p = apiKeyProviders.find((p) => p.id === selection.providerId);
      if (!p) return null;
      return <ApiKeyDetail key={p.id} provider={p} onRefresh={refreshAuthProviders} enabledModels={enabledModels} contextSettings={contextSettings(p.id)} />;
    }
    if (selection.type === "provider") {
      const provider = config.providers?.[selection.name];
      // Only an entry the list shows as custom: an overrides-only one waits for the provider lists.
      if (!provider || !providers.some(([id]) => id === selection.name)) return null;
      return (
        <ProviderDetail
          key={selection.name}
          name={selection.name}
          editingName={providerNameDraft?.provider === selection.name ? providerNameDraft.name : selection.name}
          fallbackLabel={customProviderLabel(selection.name, {})}
          provider={provider}
          onChange={(p) => draft.updateProvider(selection.name, p)}
          onEditingNameChange={(n) => setProviderNameDraft(n === selection.name ? null : { provider: selection.name, name: n })}
          onRename={(n) => draft.renameProvider(selection.name, n)}
          onDelete={() => draft.deleteProvider(selection.name)}
          onAddModels={(models) => draft.addDiscoveredModels(selection.name, models)}
          enabledModels={enabledModels}
        />
      );
    }
    const provider = config.providers?.[selection.providerName];
    const model = provider?.models?.[selection.index];
    if (!model) return null;
    return (
      <ModelDetail
        key={`${selection.providerName}-${selection.index}`}
        providerName={selection.providerName}
        provider={provider}
        model={model}
        onChange={(m) => draft.updateModel(selection.providerName, selection.index, m)}
        onDelete={() => draft.removeModel(selection.providerName, selection.index)}
      />
    );
  })();

  return (
    <>
    <ConfigPanelShell embedded={embedded} title={t("common.models")} subtitle="~/.pi/agent/models.json" closeLabel={t("i18n.close")} onClose={onClose}>
      <div
        style={{ display: "contents" }}
        onKeyDown={(event) => {
          // Escape leaves selection mode before Settings' own Escape closes the panel.
          if (!multi.modelSelection || event.key !== "Escape" || event.defaultPrevented) return;
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          event.preventDefault();
          multi.exitModelSelection();
        }}
      >

        <EnabledModelsBanner controller={enabledModels} />

        {/* Body */}
        <ConfigSplitView>

          {/* Left: tree */}
          <ConfigSidebar>
            <ConfigSidebarList>
              {/* Active OAuth subscriptions */}
              {activeOAuth.map((p) => {
                const isSelected = selection?.type === "oauth" && selection.providerId === p.id;
                return (
                  <ConfigSidebarItem
                    key={p.id}
                    active={isSelected}
                    onClick={() => setSelection({ type: "oauth", providerId: p.id })}
                  >
                    <ProviderIcon id={p.id} size={16} />
                    <ConfigSidebarText className="is-grow">{p.name}</ConfigSidebarText>
                    {scopeBadge(p.id)}
                  </ConfigSidebarItem>
                );
              })}

              {/* Active API key providers */}
              {activeApiKey.map((p) => {
                const isSelected = selection?.type === "apikey" && selection.providerId === p.id;
                return (
                  <ConfigSidebarItem
                    key={p.id}
                    active={isSelected}
                    onClick={() => setSelection({ type: "apikey", providerId: p.id })}
                  >
                    <ProviderIcon id={p.id} size={16} />
                    <ConfigSidebarText className="is-grow">{p.displayName}</ConfigSidebarText>
                    {p.unresolved && (
                      <span role="img" aria-label={t("models.storedKeyUnresolved")} title={t("models.storedKeyUnresolved")}
                        style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--danger)", flexShrink: 0 }} />
                    )}
                    {scopeBadge(p.id)}
                  </ConfigSidebarItem>
                );
              })}

              {/* Divider before custom providers, only when there are active managed providers */}
              {(activeOAuth.length > 0 || activeApiKey.length > 0) && providers.length > 0 && (
                <div style={{ margin: "4px 8px", borderTop: "1px solid var(--border)" }} />
              )}

              {/* Custom providers */}
              {loading ? (
                 <div style={{ padding: "10px 8px", fontSize: 12, color: "var(--text-muted)" }}>{t("i18n.loading")}</div>
              ) : providers.map(([pName, pData]) => (
                <CustomProviderGroup
                  key={pName}
                  pName={pName}
                  pData={pData}
                  label={customProviderLabel(pName, pData)}
                  badge={scopeBadge(pName)}
                  selection={selection}
                  setSelection={setSelection}
                  modelSelection={multi.modelSelection}
                  modelDrop={multi.modelDrop}
                  modelRowKey={draft.modelRowKey}
                  modelDragProps={multi.modelDragProps}
                  selectAllModelsRef={multi.selectAllModelsRef}
                  saving={saving}
                  loadError={loadError}
                  addModel={draft.addModel}
                  moveModel={draft.moveModel}
                  sortModels={draft.sortModels}
                  startModelSelection={multi.startModelSelection}
                  exitModelSelection={multi.exitModelSelection}
                  toggleSelectedModel={multi.toggleSelectedModel}
                  selectAllModels={multi.selectAllModels}
                  clearModelSelection={multi.clearModelSelection}
                  deleteSelectedModels={multi.deleteSelectedModels}
                />
              ))}
            </ConfigSidebarList>

            {/* Add provider */}
            {/* The picker chooses first; its choice opens the detail on a phone. */}
            <ConfigListAction onClick={(event) => { event.preventDefault(); setPickerOpen(true); }}>{t("i18n.addProvider")}</ConfigListAction>
          </ConfigSidebar>

          {/* Right: detail */}
          <ConfigDetail>
            <ConfigDetailStack className="is-fill">
              {loading ? null : detailContent ?? (
                <ConfigEmptyState>{t("i18n.selectProviderModel")}</ConfigEmptyState>
              )}
            </ConfigDetailStack>
          </ConfigDetail>
        </ConfigSplitView>

        {/* Footer */}
        <ConfigFooter status={(loadError || saveError) ? (
          <span style={{ color: "var(--danger)" }}>
            {loadError ? t("models.configUnreadable", { error: loadError }) : saveError}
          </span>
        ) : t("models.applyHelp")}>
          {!embedded && <ConfigButton onClick={onClose}>{t("i18n.cancel")}</ConfigButton>}
          <ConfigButton
            variant="primary"
            onClick={draft.handleSave}
            disabled={saving || savedOk || loadError !== null}
            className={savedOk ? "is-success" : undefined}
          >
            {savedOk && (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"
                className="config-button-success-icon">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
             <span>{savedOk ? t("i18n.saved") : saving ? t("i18n.saving") : t("i18n.save")}</span>
          </ConfigButton>
        </ConfigFooter>
      </div>
    </ConfigPanelShell>
    {pickerOpen && (
      <AddProviderPicker
        oauthProviders={oauthProviders}
        apiKeyProviders={apiKeyProviders}
        onSelectOAuth={(id) => { setSelection({ type: "oauth", providerId: id }); openDetail(); }}
        onSelectApiKey={(id) => { setSelection({ type: "apikey", providerId: id }); openDetail(); }}
        onAddCustom={() => { draft.addCustomProvider(); openDetail(); }}
        onClose={() => setPickerOpen(false)}
      />
    )}
    </>
  );
}
