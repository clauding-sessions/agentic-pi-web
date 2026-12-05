// Settings › General › Language: the interface language, among the bundled ones.
import { useI18n } from "@/hooks/useI18n";

export function LanguageSection() {
  const { locale, setLocale, supportedLocales, t } = useI18n();
  return (
    <section className="settings-general-section">
      <h3 className="settings-general-heading">{t("common.language")}</h3>
      <div role="radiogroup" aria-label={t("common.language")} className="settings-language-options">
        {supportedLocales.map((plugin) => {
          const selected = locale === plugin.id;
          return (
            <button
              key={plugin.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => setLocale(plugin.id as typeof locale)}
              className="settings-language-option"
            >
              <span className="settings-language-radio">
                {selected && <span className="settings-language-radio-dot" />}
              </span>
              <span className="settings-language-label">{plugin.label}</span>
              <span className="settings-language-code">{plugin.id}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
