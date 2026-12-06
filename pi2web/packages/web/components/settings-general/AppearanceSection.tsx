// Settings › General › Appearance: the theme, each shown in its own colours.
import { useI18n } from "@/hooks/useI18n";
import { useTheme } from "@/hooks/useTheme";
import { THEME_OPTIONS } from "@/lib/appearance/theme";

export function AppearanceSection() {
  const { t } = useI18n();
  const { preference, setThemePreference } = useTheme();
  return (
    <section className="settings-general-section">
      <h3 className="settings-general-heading">{t("settings.appearance")}</h3>
      <div role="radiogroup" aria-label={t("settings.appearance")} className="settings-theme-options">
        {THEME_OPTIONS.map((option) => (
          <label
            key={option.id}
            className="settings-theme-option"
            data-system={option.id === "auto" || undefined}
            data-wide={option.id === "contrast-light" || option.id === "contrast-dark" || option.id === "zenburn" || undefined}
          >
            <input
              type="radio"
              name="theme"
              value={option.id}
              checked={preference === option.id}
              onChange={() => setThemePreference(option.id)}
              className="sr-only"
            />
            {/* A data-theme span paints with that theme's own variables. System is a switch, not a
                palette: a neutral tile with a light and a dark chip beside its name. */}
            {option.id === "auto" ? (
              <span className="settings-theme-swatch settings-theme-system" aria-hidden="true">
                <span data-theme="light" className="settings-theme-chip" />
                <span data-theme="dark" className="settings-theme-chip" />
                <span className="settings-theme-system-name">{t(option.label)}</span>
              </span>
            ) : (
              <span className="settings-theme-swatch" aria-hidden="true">
                <span data-theme={option.id} className="settings-theme-fill">
                  <span className="settings-theme-name">{t(option.label)}</span>
                </span>
              </span>
            )}
            <span className="sr-only">{t(option.label)}</span>
          </label>
        ))}
      </div>
    </section>
  );
}
