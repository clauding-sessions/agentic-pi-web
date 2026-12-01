// GET /api/file-index?cwd=/abs[&q=…]: the `@` menu's files. Without `q` the
// first files for the page to filter; with `q`, the best matches from the
// whole listing. The folder must be in the file scope, like a listing.
import { checkListableDirectory, checkedAbsolutePath, type FileIndex, type FileScope } from "@pi2web/files";
import { readQuery, type App } from "@pi2web/server";
import { FileIndexQuery } from "./schemas.ts";
import { fileErrors } from "./scope.ts";

export function fileIndexRoutes(app: App, scope: FileScope, index: FileIndex): void {
  app.get("/api/file-index", async (c) => {
    const { cwd, q } = readQuery(c, FileIndexQuery);
    return fileErrors(async () => {
      const folder = checkedAbsolutePath(cwd);
      await checkListableDirectory(scope, folder);
      c.header("Cache-Control", "no-store");
      return c.json(q ? await index.search(folder, q) : await index.files(folder));
    });
  });
}
