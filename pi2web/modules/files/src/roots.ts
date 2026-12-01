// The files module's allow-list: the folders of the session list and their
// project roots, the folders of sessions pi runs that have no file yet, and
// what the user granted (packages/files, access.ts).
import { FileAccess } from "@pi2web/files";
import { SessionCatalog, resolveProject, sessionsDir } from "@pi2web/session-files";
import type { ServerContext } from "@pi2web/server";

export function createFileAccess(ctx: ServerContext): FileAccess {
  // Headers only (`summaries`): the list's folders, without reading transcripts.
  const catalog = new SessionCatalog(() => sessionsDir(ctx.config));
  return new FileAccess(async () => {
    const roots = new Set<string>();
    for (const row of await catalog.summaries().catch(() => [])) {
      if (row.cwd) roots.add(row.cwd);
      if (row.projectRoot) roots.add(row.projectRoot);
    }
    for (const proc of ctx.processes.sessions()) {
      roots.add(proc.cwd);
      roots.add((await resolveProject(proc.cwd)).projectRoot);
    }
    return roots;
  });
}
