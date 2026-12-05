// The enabledModels switches outside a provider's model list: the panel's banner, and a models.json provider's own
// switch with the note on why it cannot move.

import { useI18n } from "@/hooks/useI18n";
import type { EnabledModelsController } from "@/hooks/models-settings/useEnabledModels";
import {
  ENABLED_MODELS_FAILURE_KEYS,
  enabledModelsProviderToggle,
  findProviderView,
} from "@/lib/models-settings/enabled-models-view";
import { ConfigButton, ConfigSwitch } from "@/components/settings-ui/ConfigControls";


/** Panel-wide note shown while `enabledModels` narrows the selector. */
export function EnabledModelsBanner({ controller }: { controller: EnabledModelsController }) {
  const { t } = useI18n();
  const { view, pending } = controller;
  if (!view) return null;
  const scoped = !view.allEnabled;
  const stale = view.stalePatterns.length;
  if (!scoped && stale === 0) return null;

  return (
    <div className="enabled-models-banner">
      <span
        className="enabled-models-banner-text"
        {...(stale > 0 ? { title: t("models.enabledStaleHint") } : {})}
      >
        {/* Name the setting and the file that holds it: the count alone left
            the user guessing where the panel wrote, and both read the same in
            every language. A long path is what gets cut, never the numbers. */}
        <code className="enabled-models-banner-key" title={view.settingsPath}>
          {view.settingsPath}
        </code>
        <code className="enabled-models-banner-facts">
          {`· enabledModels ${view.enabledTotal}/${view.availableTotal}`}
          {stale > 0 && ` · ${t("models.enabledStale", { count: stale })}`}
        </code>
      </span>
      {view.editable && stale > 0 && (
        <ConfigButton
          size="small"
          onClick={controller.pruneStale}
          disabled={pending !== null}
          title={t("models.enabledPruneHint")}
        >
          {t("models.enabledPrune")}
        </ConfigButton>
      )}
      {view.editable && scoped && (
        <ConfigButton
          size="small"
          onClick={controller.clearScope}
          disabled={pending !== null}
          title={t("models.enabledClearHint")}
        >
          {t("models.enabledClear")}
        </ConfigButton>
      )}
    </div>
  );
}

/**
 * The single switch a models.json provider gets, for its detail header next to
 * the provider's own buttons.
 *
 * Such a provider has no rows of its own — the panel edits its models directly
 * — so this switch is the whole control, and it is checked only while every one
 * of those models is enabled. Why it cannot move is the note under the detail
 * header (`EnabledModelsProviderSwitchNote`), which the switch points at: a
 * tooltip alone never shows on a touch screen.
 */
export function EnabledModelsProviderSwitch({
  providerId,
  controller,
  noteId,
}: {
  providerId: string;
  controller: EnabledModelsController;
  /** The id `EnabledModelsProviderSwitchNote` renders under the header. */
  noteId: string;
}) {
  const { t } = useI18n();
  const { view, loading, pending, failure } = controller;
  const provider = findProviderView(view, providerId);
  const message = failure ? (failure.messageKey ? t(failure.messageKey) : failure.message) : null;
  const describedBy = providerSwitchBlockKey(controller, providerId) ? noteId : undefined;

  if (loading && !view) return null;
  if (!provider) {
    return (
      <ConfigSwitch
        checked={false}
        disabled
        label={t("models.enabledProviderToggle", { provider: providerId })}
        describedBy={describedBy}
        onChange={() => {}}
      />
    );
  }

  const toggle = enabledModelsProviderToggle(view, provider);
  return (
    <>
      {message && <span className="enabled-models-switch-error">{message}</span>}
      <ConfigSwitch
        checked={toggle.checked}
        loading={pending === `provider:${provider.id}`}
        disabled={pending !== null || toggle.blocked}
        label={t("models.enabledProviderToggle", { provider: provider.name })}
        describedBy={describedBy}
        onChange={(checked) => controller.setProvider(provider.id, checked)}
      />
    </>
  );
}


/** Why a models.json provider's switch cannot move, as a message key, or null while it can or is not shown. */
function providerSwitchBlockKey(controller: EnabledModelsController, providerId: string): string | null {
  const { view, loading } = controller;
  if (loading && !view) return null;
  const provider = findProviderView(view, providerId);
  // Missing from the runtime: edits not saved yet, no models, or a key that
  // does not work — never a sign-in, so do not send the user looking for one.
  if (!provider) return "models.enabledCustomEmpty";
  const { reason } = enabledModelsProviderToggle(view, provider);
  return reason ? ENABLED_MODELS_FAILURE_KEYS[reason] : null;
}


/** The note under a models.json provider's detail header saying why its switch cannot move. */
export function EnabledModelsProviderSwitchNote({
  providerId,
  controller,
  id,
}: {
  providerId: string;
  controller: EnabledModelsController;
  id: string;
}) {
  const { t } = useI18n();
  const key = providerSwitchBlockKey(controller, providerId);
  return key ? <div id={id} className="config-detail-heading-note">{t(key)}</div> : null;
}
