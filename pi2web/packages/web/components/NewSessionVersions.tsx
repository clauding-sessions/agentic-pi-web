// The new-session page's versions line: "web v<x> → v<latest> ↗ · pi v<y>".
// The update link shows only when a newer Pi2Web is published.
import { useEffect, useState } from "react";
import { usePiVersion } from "@/hooks/usePiVersion";
import { useI18n } from "@/hooks/useI18n";
import { checkAppUpdate, foundAppUpdate } from "@/lib/api/app-update";
import type { AppUpdateResponse } from "@/lib/api-types";
import { APP_VERSION } from "@/lib/versions";

export function NewSessionVersions() {
  const { t } = useI18n();
  const piVersion = usePiVersion();
  return (
    <span className="new-session-meta">
      <span>web v{APP_VERSION}</span>
      <NewSessionUpdateLink label={(version) => t("appUpdate.releaseNotes", { version })} />
      <span aria-hidden="true">·</span>
      <span className="new-session-meta-pi">pi v{piVersion ?? "…"}</span>
    </span>
  );
}

function NewSessionUpdateLink({
  label,
}: {
  label: (version: string) => string;
}) {
  const [update, setUpdate] = useState<AppUpdateResponse | null>(foundAppUpdate);

  useEffect(() => {
    if (foundAppUpdate()) return;
    let cancelled = false;
    void checkAppUpdate().then((result) => {
      if (!cancelled && result) setUpdate(result);
    });
    return () => { cancelled = true; };
  }, []);

  if (!update) return null;
  const accessibleLabel = label(update.latestVersion);

  // In the versions line, after the version in use: "→ v<latest> ↗".
  return (
    <>
      <span className="new-session-meta-arrow" aria-hidden="true">→</span>
      <a
        className="new-session-update"
        href={update.releaseUrl}
        target="_blank"
        rel="noopener noreferrer"
        title={accessibleLabel}
        aria-label={accessibleLabel}
      >
        v{update.latestVersion}
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M7 17 17 7" />
          <path d="M7 7h10v10" />
        </svg>
      </a>
    </>
  );
}
