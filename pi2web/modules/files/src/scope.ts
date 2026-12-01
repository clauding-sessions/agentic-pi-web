// The local file scope (S7, PLAN §8 E18): the folders of the sessions pi
// keeps and their projects, the folders pi runs in now, and the folders the
// user chose (a new session's folder, a worktree, an allowed link target).
// Single files elsewhere are readable by path, as pi could read them.
import { ChosenFolders, FileError, FileScope } from "@pi2web/files";
import { fail, type ServerContext } from "@pi2web/server";
import { SessionCatalog } from "@pi2web/session-files";

export function localScope(ctx: ServerContext): FileScope {
  const catalog = SessionCatalog.shared(ctx.config);
  const chosen = ChosenFolders.at(ctx.config.stateDir);
  return new FileScope(
    async () => {
      const roots: string[] = [];
      // The last list is enough: a session started a moment ago is in `processes`.
      for (const s of await catalog.list({ allowStale: true }).catch(() => [])) {
        if (s.cwd) roots.push(s.cwd);
        if (s.projectRoot) roots.push(s.projectRoot);
      }
      for (const p of ctx.processes.sessions()) roots.push(p.cwd);
      roots.push(...(await chosen.list()));
      return roots;
    },
    { readOutsideRoots: true },
  );
}

/** Runs `work`, turning the files package's refusals into short answers; other errors go to the central handler. */
export async function fileErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof FileError) fail(error.status, error.message);
    throw error;
  }
}
