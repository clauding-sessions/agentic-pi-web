// The model that names new sessions (Settings › General):
//   GET /api/sessions/title-settings  { model: { provider, modelId } | null }
//   PUT /api/sessions/title-settings  the same; answers what was saved
import { readJson, type App } from "@pi2web/server";
import { TitleSettings, type TitleSettingsStore } from "../models/title-settings-store.ts";

export function titleRoutes(app: App, settings: TitleSettingsStore): void {
  app.get("/api/sessions/title-settings", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await settings.read());
  });
  app.put("/api/sessions/title-settings", async (c) => {
    const next = await readJson(c, TitleSettings);
    await settings.write(next);
    return c.json(next);
  });
}
