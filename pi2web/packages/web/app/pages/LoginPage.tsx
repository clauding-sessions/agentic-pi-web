// The password and access-token login page.
import { useEffect, useState, type FormEvent } from "react";
import { I18nProvider, useI18n } from "@/hooks/useI18n";
import { safeLoginDestination } from "@/lib/navigation/login-destination";
import { readWebAuth, signIn } from "@/lib/api/web-auth";

function safeDestination(): string {
  const destination = new URLSearchParams(window.location.search).get("next");
  return safeLoginDestination(destination, window.location.origin);
}

function LoginForm() {
  const { t } = useI18n();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // `token` (the default) or `password`, as the server is configured.
  const [mode, setMode] = useState<"token" | "password">("token");

  useEffect(() => {
    let live = true;
    readWebAuth()
      .then((status) => {
        if (!live || !status) return;
        // Already signed in, or no login configured: nothing to do here.
        if (status.authenticated || status.enabled === false) window.location.replace(safeDestination());
        else if (status.mode === "password") setMode("password");
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const credentialLabel = mode === "token" ? t("auth.accessToken") : t("auth.password");

  const failureMessage = (status: number, retryAfterSeconds: number | null): string => {
    if (status === 401) return mode === "token" ? t("auth.invalidToken") : t("auth.invalidPassword");
    if (status !== 429) return t("auth.loginFailed");
    return t("auth.tooManyAttempts", { seconds: retryAfterSeconds ?? 1 });
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await signIn(password);
      if (!result.ok) {
        setError(failureMessage(result.status, result.retryAfterSeconds));
        return;
      }
      window.location.replace(safeDestination());
    } catch {
      setError(t("auth.loginFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="web-login-page">
      <div className="web-login-shell">
        <header className="web-login-brand">
          <img src="/icons/apple-touch-icon.png" width={52} height={52} alt="" fetchPriority="high" />
          <div>
            <h1>Pi2Web</h1>
            <p>{mode === "token" ? t("auth.tokenPrompt") : t("auth.prompt")}</p>
          </div>
        </header>
        <form className="web-login-form" onSubmit={submit}>
          <div className="web-login-composer">
            <label className="web-login-label" htmlFor="web-login-password">{credentialLabel}</label>
            <input
              id="web-login-password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={credentialLabel}
              autoComplete="current-password"
              autoFocus
              required
              disabled={busy}
            />
            <button type="submit" disabled={busy || !password}>
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="2" y1="7" x2="11" y2="7" />
                <polyline points="7.5 3 12 7 7.5 11" />
              </svg>
              {busy ? t("auth.loggingIn") : t("auth.logIn")}
            </button>
          </div>
          <p className="web-login-error" role="alert" aria-live="polite">{error}</p>
        </form>
      </div>
    </main>
  );
}

export function LoginPage() {
  return <I18nProvider><LoginForm /></I18nProvider>;
}
