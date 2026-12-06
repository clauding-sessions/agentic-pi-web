// The new-session page's versions line: "web v<x> · pi v<y>".
import { usePiVersion } from "@/hooks/usePiVersion";
import { APP_VERSION } from "@/lib/versions";

export function NewSessionVersions() {
  const piVersion = usePiVersion();
  return (
    <span className="new-session-meta">
      <span>web v{APP_VERSION}</span>
      <span aria-hidden="true">·</span>
      <span className="new-session-meta-pi">pi v{piVersion ?? "…"}</span>
    </span>
  );
}
