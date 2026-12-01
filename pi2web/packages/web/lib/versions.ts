// Version labels in the UI. Pi2Web's own version is fixed at build time; pi's
// is the system pi the server found (`/api/status`), which `pi update` changes
// without a new Pi2Web build.
import { useEffect, useState } from "react";

export const APP_VERSION: string = typeof __P2W_VERSION__ === "string" ? __P2W_VERSION__ : "0.0.0";

let piVersionRequest: Promise<string | undefined> | null = null;

function fetchPiVersion(): Promise<string | undefined> {
  piVersionRequest ??= fetch("/api/status", { credentials: "same-origin" })
    .then((response) => (response.ok ? response.json() : null))
    .then((body: { pi?: { ok?: boolean; version?: string } } | null) => (body?.pi?.ok ? body.pi.version : undefined))
    .catch(() => {
      piVersionRequest = null;
      return undefined;
    });
  return piVersionRequest;
}

/** The system pi's version, once the server has answered. */
export function usePiVersion(): string | undefined {
  const [version, setVersion] = useState<string | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void fetchPiVersion().then((value) => {
      if (live) setVersion(value);
    });
    return () => {
      live = false;
    };
  }, []);
  return version;
}
