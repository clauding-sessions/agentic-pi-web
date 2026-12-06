// Settings › General, last: signing out, while the browser password is on.
import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { readWebAuth, signOut } from "@/lib/api/web-auth";
import { clearStoredDrafts } from "@/lib/chat-input/draft-store";
import { ConfigButton } from "../settings-ui/ConfigControls";

export function SignOutSection() {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void readWebAuth()
      .then((data) => setEnabled(data?.enabled === true))
      .catch(() => {});
  }, []);

  const logOut = async () => {
    setSigningOut(true);
    setError("");
    try {
      await signOut();
      // Unsent text stays in this browser's storage otherwise.
      clearStoredDrafts();
      window.location.replace("/login");
    } catch {
      setError(t("auth.logoutFailed"));
    } finally {
      setSigningOut(false);
    }
  };

  if (!enabled) return null;
  return (
    <section className="settings-general-section">
      <ConfigButton variant="secondary" disabled={signingOut} onClick={() => void logOut()}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M10 17l5-5-5-5M15 12H3M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
        </svg>
        {signingOut ? t("auth.loggingOut") : t("auth.logOut")}
      </ConfigButton>
      {error && <p role="alert" className="settings-general-error">{error}</p>}
    </section>
  );
}
