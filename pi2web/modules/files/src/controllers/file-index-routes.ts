// GET /api/file-index?cwd=/abs[&q=…]: the `@` menu's files.
import { readQuery, type App } from "@pi2web/server";
import { FileIndexQuery } from "../models/schemas.ts";
import type { FileIndexService } from "../services/file-index-service.ts";
import { fileErrors } from "./file-errors.ts";

export function fileIndexRoutes(app: App, fileIndex: FileIndexService): void {
  app.get("/api/file-index", async (c) => {
    const { cwd, q } = readQuery(c, FileIndexQuery);
    const files = await fileErrors(() => fileIndex.files(cwd, q));
    c.header("Cache-Control", "no-store");
    return c.json(files);
  });
}
