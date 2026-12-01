// The files module's allow-list: the session list's folders and what the user granted.
import { FileAccess } from "@pi2web/files";
import { sessionFolders, sessionsDir } from "@pi2web/session-files";
import type { ServerContext } from "@pi2web/server";

export function createFileAccess(ctx: ServerContext): FileAccess {
  return new FileAccess(sessionFolders(() => sessionsDir(ctx.config), () => ctx.processes.sessions().map((p) => p.cwd)));
}
