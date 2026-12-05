// The folders this server's file routes may reach: chosen folders, session
// folders and the folders of running sessions (@pi2web/files local-scope).
import { localFileScope, type FileScope } from "@pi2web/files";
import type { ServerContext } from "@pi2web/server";
import { SessionCatalog } from "@pi2web/session-files";

export function localScope(ctx: ServerContext): FileScope {
  const catalog = SessionCatalog.shared(ctx.config);
  return localFileScope({
    stateDir: ctx.config.stateDir,
    sessions: () => catalog.list({ allowStale: true }),
    runningCwds: () => ctx.processes.sessions().map((p) => p.cwd),
  });
}
