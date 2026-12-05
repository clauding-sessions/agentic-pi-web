// Settings › General › Fonts & layout: the fonts, the chat's font size and its width.
import { useI18n } from "@/hooks/useI18n";
import {
  CHAT_CONTENT_FONT_SIZE_DEFAULT,
  CHAT_CONTENT_FONT_SIZE_MAX,
  CHAT_CONTENT_FONT_SIZE_MIN,
  CHAT_CONTENT_WIDTH_DEFAULT,
  CHAT_CONTENT_WIDTH_MAX,
  CHAT_CONTENT_WIDTH_MIN,
  useChatAppearance,
} from "@/hooks/useChatAppearance";
import { FontSettings } from "../FontSettings";
import { ConfigButton } from "../settings-ui/ConfigControls";

/** A slider in pixels with its value and a button back to the default. */
function PixelRange({ id, label, resetLabel, value, min, max, step, fallback, onChange }: {
  id: string;
  label: string;
  resetLabel: string;
  value: number;
  min: number;
  max: number;
  step: number;
  fallback: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="settings-chat-option settings-chat-range-option">
      <div className="settings-chat-range-header">
        <label htmlFor={id}>{label}</label>
        <output htmlFor={id}>{value}px</output>
        <ConfigButton
          variant="ghost"
          size="small"
          className="settings-chat-reset"
          title={resetLabel}
          aria-label={resetLabel}
          disabled={value === fallback}
          onClick={() => onChange(fallback)}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5" />
          </svg>
        </ConfigButton>
      </div>
      <input id={id} type="range" min={min} max={max} step={step} value={value} onChange={(event) => onChange(Number(event.target.value))} />
    </div>
  );
}

export function TypographySection() {
  const { t } = useI18n();
  const { width, setWidth, fontSize, setFontSize } = useChatAppearance();
  return (
    <section className="settings-general-section">
      <h3 className="settings-general-heading">{t("settings.typography")}</h3>
      <p id="settings-typography-description" className="settings-general-description">{t("settings.fontDescription")}</p>
      <div className="settings-chat-options">
        <FontSettings />
        <PixelRange
          id="settings-chat-content-font-size"
          label={t("settings.chatContentFontSize")}
          resetLabel={t("settings.resetChatContentFontSize")}
          value={fontSize}
          min={CHAT_CONTENT_FONT_SIZE_MIN}
          max={CHAT_CONTENT_FONT_SIZE_MAX}
          step={1}
          fallback={CHAT_CONTENT_FONT_SIZE_DEFAULT}
          onChange={setFontSize}
        />
        <PixelRange
          id="settings-chat-content-width"
          label={t("settings.chatContentWidth")}
          resetLabel={t("settings.resetChatContentWidth")}
          value={width}
          min={CHAT_CONTENT_WIDTH_MIN}
          max={CHAT_CONTENT_WIDTH_MAX}
          step={10}
          fallback={CHAT_CONTENT_WIDTH_DEFAULT}
          onChange={setWidth}
        />
      </div>
    </section>
  );
}
