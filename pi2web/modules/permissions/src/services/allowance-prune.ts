// The "allow in this session" files of deleted sessions (T7.4/3) go when the
// server starts: a session whose file is gone keeps none.
import type { SessionAllowances } from "@pi2web/permissions";
import type { ServerContext } from "@pi2web/server";
import { listSessionFiles, sessionIdOfFile, sessionsDir } from "@pi2web/session-files";

export async function pruneAllowances(allowances: SessionAllowances, ctx: Pick<ServerContext, "config" | "log">): Promise<void> {
  try {
    const files = await listSessionFiles(await sessionsDir(ctx.config));
    // No session file read at all (an unreadable folder): nothing is removed.
    if (files.length === 0) return;
    const ids = new Set(files.map(sessionIdOfFile));
    await allowances.prune((id) => ids.has(id));
  } catch (error) {
    ctx.log.warn(`Session permissions were not cleaned up: ${error instanceof Error ? error.message : String(error)}`);
  }
}
