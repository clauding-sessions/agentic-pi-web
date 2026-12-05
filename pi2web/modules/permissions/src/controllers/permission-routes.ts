// Settings › Permissions:
//   GET /api/tool-permissions  { settings, defaults, unreadable? }
//   PUT /api/tool-permissions  { settings } replace the rules; answers like GET
import { readJson, type App } from "@pi2web/server";
import { PutPermissionsBody } from "../models/schemas.ts";
import type { PermissionSettingsService } from "../services/permission-settings.ts";

export function permissionRoutes(app: App, permissions: PermissionSettingsService): void {
  app.get("/api/tool-permissions", async (c) => c.json(await permissions.read()));
  app.put("/api/tool-permissions", async (c) => {
    const { settings } = await readJson(c, PutPermissionsBody);
    return c.json(await permissions.replace(settings));
  });
}
