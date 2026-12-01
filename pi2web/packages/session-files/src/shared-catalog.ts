// One session catalog per server, shared by the modules that need the list:
// the sessions module serves it, the file module derives its allowed folders
// from it. Modules do not import each other (PLAN.md §3), so the one instance
// lives here, keyed by the server's context.
import { join } from "node:path";
import { SessionCatalog } from "./catalog.ts";
import { sessionsDir, type SessionDirConfig } from "./files.ts";

interface CatalogProcess {
  client: { onEvent(listener: (event: { type: string }) => void): unknown };
}

/** The parts of the server's context the catalog uses (structural, so this package needs no server). */
export interface CatalogHost {
  config: SessionDirConfig & { stateDir: string };
  processes: {
    onStart(listener: (proc: CatalogProcess) => void): unknown;
    onExit(listener: () => void): unknown;
  };
}

const catalogs = new WeakMap<CatalogHost, SessionCatalog>();

export function sessionCatalog(host: CatalogHost): SessionCatalog {
  let catalog = catalogs.get(host);
  if (catalog) return catalog;
  const created = new SessionCatalog(() => sessionsDir(host.config), join(host.config.stateDir, "session-index.json"));
  // What changes the list: a run that ended (count, first message), a rename, a session that started or stopped.
  host.processes.onStart((proc) => {
    created.invalidate();
    proc.client.onEvent((event) => {
      if (event.type === "agent_end" || event.type === "session_info_changed") created.invalidate();
    });
  });
  host.processes.onExit(() => created.invalidate());
  catalogs.set(host, created);
  catalog = created;
  return catalog;
}
