import { useEffect, useId, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { EnabledModelsController } from "@/hooks/models-settings/useEnabledModels";
import { useCatalogRefresh } from "@/hooks/models-settings/useCatalogRefresh";
import {
  enabledModelsBulkActions,
  filterEnabledModels,
  findProviderView,
  isLastEnabledModel,
} from "@/lib/models-settings/enabled-models-view";
import { ConfigButton, ConfigSwitch } from "./settings-ui/ConfigControls";
import { ModelContextWindow, type ModelContextSettings } from "./ModelContextWindow";

/** Per-model switches for a provider that owns its own model list. */
export function EnabledModelsSection({
  providerId,
  controller,
  contextSettings,
  emptyCatalogHint,
}: {
  providerId: string;
  controller: EnabledModelsController;
  contextSettings?: ModelContextSettings;
  emptyCatalogHint?: string;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const { view, loading, pending, failure } = controller;
  const provider = findProviderView(view, providerId)
    ?? (emptyCatalogHint && !failure ? { id: providerId, models: [], enabledCount: 0 } : undefined);
  const catalog = useCatalogRefresh(providerId, controller.refresh);
  const noteId = useId();

  useEffect(() => setQuery(""), [providerId]);

  if (loading && !view) {
    return <div className="enabled-models-empty">{t("agents.modelsLoading")}</div>;
  }
  if (!provider) {
    return failure?.message
      ? <div className="enabled-models-error">{failure.message}</div>
      : <div className="enabled-models-empty">{t("models.enabledUnavailable")}</div>;
  }

  const shown = filterEnabledModels(provider.models, query);
  const bulk = enabledModelsBulkActions(view, shown);
  const filtered = shown.length !== provider.models.length;
  const busy = pending !== null;
  const bulkKey = `provider:${provider.id}`;
  // Why switches cannot move is visible text they point at: a tooltip never shows on a touch screen.
  const editable = view?.editable === true;
  const scopeNoteId = `${noteId}-scope`;
  const lastModelNoteId = `${noteId}-last`;
  const contextNoteId = `${noteId}-context`;
  const disableBlockedByLastModel = editable && !bulk.canDisable && bulk.disableRefs.length > 0;
  const showLastModelNote = disableBlockedByLastModel || (editable && shown.some((model) => isLastEnabledModel(view, model)));
  // A provider-wide action is resolved server-side so models the browser has
  // not seen yet follow it too; a filtered action names its rows explicitly.
  const runBulk = (enabled: boolean, refs: string[]) => {
    if (filtered) controller.setModels(bulkKey, refs, enabled);
    else controller.setProvider(provider.id, enabled);
  };

  return (
    <div className="enabled-models-section">
      <div className="enabled-models-header">
        <span className="enabled-models-title">{t("models.enabledSection")}</span>
        <span className="enabled-models-count">
          {t("models.enabledCount", { enabled: provider.enabledCount, total: provider.models.length })}
        </span>
        <ConfigButton
          size="small"
          disabled={busy || !bulk.canEnable}
          aria-describedby={editable ? undefined : scopeNoteId}
          onClick={() => runBulk(true, bulk.enableRefs)}
        >
          {filtered ? t("models.enableShown") : t("models.enableAll")}
        </ConfigButton>
        <ConfigButton
          size="small"
          disabled={busy || !bulk.canDisable}
          aria-describedby={!editable ? scopeNoteId : disableBlockedByLastModel ? lastModelNoteId : undefined}
          onClick={() => runBulk(false, bulk.disableRefs)}
        >
          {filtered ? t("models.disableShown") : t("models.disableAll")}
        </ConfigButton>
        <ConfigButton
          size="small"
          disabled={busy || catalog.refreshing}
          title={t("models.refreshCatalogHint")}
          onClick={catalog.refresh}
        >
          {catalog.refreshing ? t("models.refreshingCatalog") : t("models.refreshCatalog")}
        </ConfigButton>
      </div>

      {catalog.note && <div className="enabled-models-note">{t(catalog.note)}</div>}

      {!editable && <div id={scopeNoteId} className="enabled-models-note">{t("models.enabledProjectScope")}</div>}
      {showLastModelNote && <div id={lastModelNoteId} className="enabled-models-note">{t("models.enabledLastModel")}</div>}
      {failure && (
        <div className="enabled-models-error">
          {failure.messageKey ? t(failure.messageKey) : failure.message}
        </div>
      )}

      {provider.models.length > 8 && (
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("models.enabledFilterPlaceholder", { count: provider.models.length })}
          aria-label={t("models.enabledFilter")}
          className="enabled-models-filter"
        />
      )}
      {contextSettings && provider.models.length > 0 && <div id={contextNoteId} className="enabled-models-note">{t("models.contextOverrideHelp")}</div>}
      <div className="enabled-models-list">
        {shown.length === 0 ? (
          <div className="enabled-models-empty">{(provider.models.length === 0 && emptyCatalogHint) || t("models.enabledNoMatches")}</div>
        ) : shown.map((model) => {
          const lastOne = isLastEnabledModel(view, model);
          const override = contextSettings?.overrides?.[model.id];
          const contextValue = override && typeof override === "object" && !Array.isArray(override)
            ? (override as Record<string, unknown>).contextWindow : undefined;
          return (
            <div key={model.ref} className="enabled-models-row">
              <span className="enabled-models-row-text">
                <span className="enabled-models-row-name">{model.name}</span>
                <code className="enabled-models-row-id">{model.id}</code>
              </span>
              {model.thinkingPin && (
                <span className="enabled-models-pin" title={t("models.enabledPinHint")}>
                  {model.thinkingPin}
                </span>
              )}
              {contextSettings && (
                <ModelContextWindow
                  modelName={model.name}
                  effective={model.contextWindow}
                  value={contextValue}
                  disabled={contextSettings.disabled}
                  describedBy={contextNoteId}
                  onChange={(value) => contextSettings.onChange(model.id, value)}
                />
              )}
              <ConfigSwitch
                checked={model.enabled}
                loading={pending === model.ref}
                disabled={busy || !view?.editable || lastOne}
                label={t("models.enabledToggle", { model: model.name })}
                describedBy={!editable ? scopeNoteId : lastOne ? lastModelNoteId : undefined}
                onChange={(checked) => controller.setModels(model.ref, [model.ref], checked)}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
