// The server's allowed folders: every folder a pi session works in (from the
// session list, and sessions pi runs that have no file yet), their projects'
// main folders, and what the user chose since the server started. One
// instance per server, shared by the modules that read or grant them.
import { sessionCatalog, type CatalogHost } from "@pi2web/session-files";
import { FileRoots } from "./roots.ts";

export interface RootsHost extends CatalogHost {
  processes: CatalogHost["processes"] & { sessions(): readonly { cwd: string }[] };
}

const rootsByHost = new WeakMap<RootsHost, FileRoots>();

export function sessionFileRoots(host: RootsHost): FileRoots {
  let roots = rootsByHost.get(host);
  if (!roots) {
    const catalog = sessionCatalog(host);
    roots = new FileRoots(async () => {
      // The last list is enough: a session started a moment ago runs, and its folder is below.
      const sessions = await catalog.list({ allowStale: true });
      return [...sessions.flatMap((s) => [s.cwd, s.projectRoot ?? ""]), ...host.processes.sessions().map((p) => p.cwd)];
    });
    rootsByHost.set(host, roots);
  }
  return roots;
}
