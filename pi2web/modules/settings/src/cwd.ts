// The file scope a settings request's folder must pass (`checkedCwd` of
// @pi2web/files), the same as for `/api/files`.
import { localFileScope, type FileScope } from "@pi2web/files";
import type { ServerContext } from "@pi2web/server";
import { SessionCatalog } from "@pi2web/session-files";

export type CwdChecker = FileScope;

export function cwdChecker(ctx: ServerContext): CwdChecker {
  const catalog = SessionCatalog.shared(ctx.config);
  return localFileScope({
    stateDir: ctx.config.stateDir,
    sessions: () => catalog.list({ allowStale: true }),
    runningCwds: () => ctx.processes.sessions().map((p) => p.cwd),
  });
}
