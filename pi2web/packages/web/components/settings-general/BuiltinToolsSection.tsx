// Settings › General › Built-in tools: pi's global defaultTools, which the
// configured preset follows. New sessions only.
import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { readToolSettings, saveToolSettings } from "@/lib/api/general-settings";
import type { ToolSettingsResponse } from "@/lib/api-types";
import { errorMessage } from "@/lib/errors";
import { SETTINGS_BUILTIN_TOOLS } from "@/lib/tools/tool-presets";

export function BuiltinToolsSection() {
  const { t } = useI18n();
  const [settings, setSettings] = useState<ToolSettingsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void readToolSettings()
      .then((data) => {
        if (!cancelled) setSettings(data);
      })
      .catch((cause) => {
        if (!cancelled) setLoadError(errorMessage(cause));
      });
    return () => { cancelled = true; };
  }, []);

  const toggle = async (name: string, enabled: boolean) => {
    if (!settings) return;
    setSaving(true);
    setSaveError(null);
    try {
      const builtinTools = enabled ? [...settings.builtinTools, name] : settings.builtinTools.filter((tool) => tool !== name);
      setSettings(await saveToolSettings({ builtinTools }));
    } catch (cause) {
      setSaveError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  if (loadError) return <p role="alert" className="settings-general-error">{loadError}</p>;
  if (!settings) return null;
  return (
    <section className="settings-general-section">
      <h3 className="settings-general-heading">{t("settings.builtinTools")}</h3>
      <p id="settings-builtin-tools-description" className="settings-general-description">{t("settings.builtinToolsDescription")}</p>
      <div className="settings-send-mode-options settings-builtin-tools" role="group" aria-label={t("settings.builtinTools")} aria-describedby="settings-builtin-tools-description">
        {SETTINGS_BUILTIN_TOOLS.map((name) => (
          <label key={name} className="settings-send-mode-option">
            <input
              type="checkbox"
              checked={settings.builtinTools.includes(name)}
              disabled={saving}
              onChange={(event) => void toggle(name, event.target.checked)}
              className="sr-only"
            />
            <span className="settings-send-mode-label">{name}</span>
          </label>
        ))}
      </div>
      {saveError && <p role="alert" className="settings-general-error">{saveError}</p>}
    </section>
  );
}
