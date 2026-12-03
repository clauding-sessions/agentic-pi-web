// Settings › Permissions:
//   GET /api/tool-permissions  { settings, defaults, unreadable? }
//   PUT /api/tool-permissions  { settings } replace the rules; answers like GET
import { readJson, type App } from "@pi2web/server";
import { z } from "zod";
import { DEFAULT_SETTINGS, SettingsSchema } from "./rules.ts";
import type { PermissionStore } from "./store.ts";

const Body = z.object({ settings: SettingsSchema });

export function permissionRoutes(app: App, store: PermissionStore): void {
  const answer = async () => {
    const stored = await store.read();
    return { settings: stored.settings, defaults: DEFAULT_SETTINGS, ...(stored.unreadable ? { unreadable: true } : {}) };
  };
  app.get("/api/tool-permissions", async (c) => c.json(await answer()));
  app.put("/api/tool-permissions", async (c) => {
    const { settings } = await readJson(c, Body);
    await store.write(settings);
    return c.json(await answer());
  });
}
