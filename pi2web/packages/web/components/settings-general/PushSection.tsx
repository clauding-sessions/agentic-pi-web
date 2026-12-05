// Settings › General › Notifications: asks the browser for permission and
// registers this device for push notifications.
import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { setupPushSubscription } from "@/lib/api/push";
import { errorMessage } from "@/lib/errors";

export function PushSection() {
  const { locale, t } = useI18n();
  const [registering, setRegistering] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; message: string } | null>(null);

  const register = async () => {
    if (registering) return;
    setRegistering(true);
    setStatus(null);
    try {
      if (typeof window === "undefined" || !("Notification" in window)) {
        throw new Error("unsupported or not permitted");
      }
      const permission = Notification.permission === "default"
        ? await Notification.requestPermission()
        : Notification.permission;
      if (permission !== "granted") throw new Error("unsupported or not permitted");
      const ok = await setupPushSubscription(locale);
      if (!ok) throw new Error("unsupported or not permitted");
      setStatus({ kind: "ok", message: t("settings.pushRegistered") });
    } catch (cause) {
      setStatus({ kind: "error", message: `${t("settings.pushRegisterFailed")} ${errorMessage(cause)}` });
    } finally {
      setRegistering(false);
    }
  };

  return (
    <section className="settings-general-section">
      <h3 className="settings-general-heading">{t("settings.pushPermission")}</h3>
      <div className="settings-shell-option">
        <span>{t("settings.pushPermissionDescription")}</span>
        <button
          type="button"
          className="config-button config-button-small config-button-secondary"
          disabled={registering}
          onClick={() => void register()}
        >
          {registering ? t("settings.pushRegisterLoading") : t("settings.pushRegister")}
        </button>
      </div>
      {status && (
        <p role="status" className="settings-general-error" style={status.kind === "ok" ? { color: "var(--accent)" } : undefined}>
          {status.message}
        </p>
      )}
    </section>
  );
}
