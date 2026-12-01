// GET /api/file-index?cwd=<folder>[&q=<query>] — the composer's `@` files.
// Without q: { files, truncated }, the first files for the browser to filter.
// With q: { matches }, ranked against the whole listing, so a deep file in a
// large repository is found too. The folder must be an allowed one.
import { FileAccessError, FileIndex, sessionFileRoots } from "@pi2web/file-access";
import { readQuery, type App, type ServerContext } from "@pi2web/server";
import { stat } from "node:fs/promises";
import { answer, projectFolder } from "./paths.ts";
import { FileIndexQuery } from "./schemas.ts";

export function fileIndexRoutes(app: App, ctx: ServerContext): void {
  const roots = sessionFileRoots(ctx);
  const index = new FileIndex();
  app.get("/api/file-index", (c) =>
    answer(c, async () => {
      const { cwd, q } = readQuery(c, FileIndexQuery);
      if (!cwd.startsWith("/")) throw new FileAccessError(400, "cwd must be an absolute path");
      const folder = await projectFolder(roots, cwd);
      const s = await stat(folder).catch(() => undefined);
      if (!s) throw new FileAccessError(404, "Directory not found");
      if (!s.isDirectory()) throw new FileAccessError(400, "Not a directory");
      return c.json(await index.query(folder, q));
    }),
  );
}
