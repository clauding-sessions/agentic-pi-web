// The folder a settings request names (`?cwd=`, `{ cwd }`): it decides which
// project settings apply, so it passes the same file scope as `/api/files`.
// Without one, only the global settings count.
import { stat } from "node:fs/promises";
import { localFileScope, type FileScope } from "@pi2web/files";
import { fail, type ServerContext } from "@pi2web/server";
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

/** The folder, checked: absolute, allowed, a directory. Undefined when none was given. */
export async function checkedCwd(scope: CwdChecker, value: string | undefined): Promise<string | undefined> {
  if (!value) return undefined;
  if (!value.startsWith("/") || value.includes("\0")) fail(400, "cwd must be an absolute path");
  if (!(await scope.allows(value))) fail(403, "Access denied");
  if (!(await stat(value).then((s) => s.isDirectory(), () => false))) fail(400, "Not a folder");
  return value;
}
