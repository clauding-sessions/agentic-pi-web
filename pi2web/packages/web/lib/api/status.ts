// The server's status (GET /api/status): here only the system pi's version,
// which `pi update` changes without a new Pi2Web build. Asked once per page;
// a failed read is asked again next time.

let piVersionRequest: Promise<string | undefined> | null = null;

/** The system pi's version; undefined when the server found no working pi. */
export function readPiVersion(): Promise<string | undefined> {
  piVersionRequest ??= fetch("/api/status", { credentials: "same-origin" })
    .then((response) => (response.ok ? response.json() : null))
    .then((body: { pi?: { ok?: boolean; version?: string } } | null) => (body?.pi?.ok ? body.pi.version : undefined))
    .catch(() => {
      piVersionRequest = null;
      return undefined;
    });
  return piVersionRequest;
}
