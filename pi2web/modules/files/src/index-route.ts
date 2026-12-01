// GET /api/file-index?cwd=<abs>[&q=]: the composer's `@` menu. Without `q`
// the first files for the client to filter; with `q` ranked matches from the
// whole list. The folder passes the same allow-list as /api/files.
import { stat } from "node:fs/promises";
import { FileIndex, type FileAccess } from "@pi2web/files";
import { fail, readQuery, type App } from "@pi2web/server";
import { FileIndexQuery } from "./schemas.ts";

export function indexRoutes(app: App, access: FileAccess): void {
  const index = new FileIndex();
  app.get("/api/file-index", async (c) => {
    const { cwd, q } = readQuery(c, FileIndexQuery);
    if (!(await access.allows(cwd))) fail(403, "Access denied");
    const found = await stat(cwd).catch(() => undefined);
    if (!found) fail(404, "Directory not found");
    if (!found.isDirectory()) fail(400, "Not a directory");
    if (!(await access.allowsExisting(cwd))) fail(403, "Access denied");
    return c.json(q ? { matches: await index.search(cwd, q) } : await index.files(cwd));
  });
}
