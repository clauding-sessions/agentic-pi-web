// The folders the session list works in, for the file allow-list
// (packages/files, access.ts): each session's folder and its project root,
// and the folders of sessions pi runs that have no file yet.
import { SessionCatalog } from "./catalog.ts";
import { resolveProject } from "./project.ts";

export function sessionFolders(dir: () => Promise<string>, runningCwds: () => string[]): () => Promise<Set<string>> {
  // Headers only (`summaries`): the list's folders without reading transcripts.
  const catalog = new SessionCatalog(dir);
  return async () => {
    const roots = new Set<string>();
    for (const row of await catalog.summaries().catch(() => [])) {
      if (row.cwd) roots.add(row.cwd);
      if (row.projectRoot) roots.add(row.projectRoot);
    }
    for (const cwd of runningCwds()) {
      roots.add(cwd);
      roots.add((await resolveProject(cwd)).projectRoot);
    }
    return roots;
  };
}
