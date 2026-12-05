// Settings › Agents, above the profiles: the built-in subagents switch, how many
// run at once, and the reload a change needs in the open session.
import { useI18n } from "@/hooks/useI18n";
import type { useSubagentSettings } from "@/hooks/useSubagentSettings";
import { ConfigButton, ConfigSwitch } from "../settings-ui/ConfigControls";

export function SubagentSettingRow({ settings, sessionId }: { settings: ReturnType<typeof useSubagentSettings>; sessionId: string | null }) {
  const { t } = useI18n();
  return (
    <div className="agents-feature-setting">
      <div className="agents-feature-copy">
        <strong>{t("agents.builtInTitle")}</strong>
        <span>{t("agents.builtInDescription")}</span>
        {settings.reloadNeeded && <span role="status" className="agents-feature-reload-notice">{t("agents.reloadRequired")}</span>}
      </div>
      <div className="agents-feature-actions">
        {settings.reloadNeeded && sessionId && (
          <ConfigButton size="small" onClick={() => void settings.reloadSession()} disabled={settings.reloading || settings.saving}>
            {settings.reloading ? t("agents.reloading") : t("agents.reloadSession")}
          </ConfigButton>
        )}
        <label className="agents-concurrency-control" title={t("agents.maxConcurrentDescription")}>
          <span>{t("agents.maxConcurrent")}</span>
          <input
            aria-label={t("agents.maxConcurrent")}
            type="number"
            min={1}
            max={32}
            value={settings.maxConcurrent}
            disabled={settings.loading || settings.saving}
            onChange={(event) => settings.setMaxConcurrent(Number(event.target.value))}
            onBlur={() => void settings.saveMaxConcurrent(settings.maxConcurrent)}
          />
        </label>
        <ConfigSwitch
          checked={settings.builtInEnabled}
          disabled={settings.loading || settings.reloading}
          loading={settings.saving}
          label={t("agents.builtInTitle")}
          onChange={(enabled) => void settings.toggleBuiltIn(enabled)}
        />
      </div>
    </div>
  );
}
