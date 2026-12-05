// Choosing a project folder: POST /api/cwd/validate { cwd }, GET
// /api/cwd/browse?path= the picker's folders, POST /api/cwd/browse
// { path, name } a new folder there, POST /api/default-cwd the day's
// `~/pi-cwd/YYYYMMDD`, GET /api/home.
import { readJson, readQuery, type App } from "@pi2web/server";
import { BrowseQuery, CreateFolderBody, ValidateBody } from "../models/schemas.ts";
import type { FolderService } from "../services/folder-service.ts";

export function folderRoutes(app: App, folders: FolderService): void {
  app.post("/api/cwd/validate", async (c) => {
    const { cwd } = await readJson(c, ValidateBody);
    return c.json({ success: true, ...(await folders.choose(cwd)) });
  });

  app.get("/api/cwd/browse", async (c) => {
    c.header("Cache-Control", "no-store");
    const { path } = readQuery(c, BrowseQuery);
    return c.json(await folders.browse(path));
  });

  app.post("/api/cwd/browse", async (c) => {
    const { path, name } = await readJson(c, CreateFolderBody);
    return c.json({ success: true, path: await folders.create(path, name) });
  });

  app.post("/api/default-cwd", async (c) => c.json({ cwd: await folders.today() }));

  app.get("/api/home", (c) => c.json({ home: folders.home }));
}
