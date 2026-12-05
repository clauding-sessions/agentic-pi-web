// Settings › General › Notices: pi's notices.* (#1265), which the chat shows
// between messages. The open chat is read again to show or drop them.
import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { readNotices, setNoticeShown } from "@/lib/api/general-settings";
import { errorMessage } from "@/lib/errors";
import { NOTICE_SETTING_KEYS, type NoticeSettingKey, type NoticeSettings } from "@pi2web/shared/transcript-notices";
import { ConfigSwitch } from "../settings-ui/ConfigControls";

export function NoticesSection({ sessionId, onSessionReloaded }: { sessionId: string | null; onSessionReloaded: () => void }) {
  const { t } = useI18n();
  const [notices, setNotices] = useState<NoticeSettings | null>(null);
  const [saving, setSaving] = useState<NoticeSettingKey | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void readNotices()
      .then((data) => {
        if (!cancelled) setNotices(data);
      })
      .catch((cause) => {
        if (!cancelled) setError(errorMessage(cause));
      });
    return () => { cancelled = true; };
  }, []);

  const toggle = async (key: NoticeSettingKey, shown: boolean) => {
    setSaving(key);
    setError(null);
    try {
      setNotices(await setNoticeShown(key, shown));
      if (sessionId) onSessionReloaded();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(null);
    }
  };

  return (
    <section className="settings-general-section">
      <h3 className="settings-general-heading">{t("settings.notices")}</h3>
      <div className="settings-chat-options">
        {NOTICE_SETTING_KEYS.map((key) => (
          <div key={key} className="settings-chat-option settings-chat-switch-option">
            <span>{t(`settings.notice.${key}`)}</span>
            <ConfigSwitch
              checked={notices?.[key] === true}
              loading={(notices === null && !error) || saving === key}
              disabled={saving !== null}
              label={t(`settings.notice.${key}`)}
              describedBy="settings-notices-description"
              onChange={(shown) => void toggle(key, shown)}
            />
          </div>
        ))}
      </div>
      <p id="settings-notices-description" className="settings-general-description">{t("settings.noticesDescription")}</p>
      {error && <p role="alert" className="settings-general-error">{error}</p>}
    </section>
  );
}
