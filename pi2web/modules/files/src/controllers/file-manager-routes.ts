// GET /api/open-in-explorer: whether this browser may raise a window on the
// server. POST { cwd } opens a project folder, { reveal } shows an entry
// selected in its folder.
import { fail, readJson, type App } from "@pi2web/server";
import { OpenInFileManagerBody } from "../models/schemas.ts";
import type { FileManagerService } from "../services/file-manager-service.ts";

export function fileManagerRoutes(app: App, fileManager: FileManagerService): void {
  app.get("/api/open-in-explorer", (c) => c.json({ ...fileManager.availability(c.req.header("host")), platform: fileManager.platform }));

  app.post("/api/open-in-explorer", async (c) => {
    const host = c.req.header("host");
    // Refused before the body is read.
    const { supported, reason } = fileManager.availability(host);
    if (!supported) fail(403, reason ?? "remote");
    await fileManager.open(host, await readJson(c, OpenInFileManagerBody));
    return c.json({ opened: true });
  });
}
