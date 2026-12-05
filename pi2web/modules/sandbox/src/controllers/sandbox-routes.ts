// Settings › Sandbox:
//   GET /api/sandbox/settings  { settings, home, available: { ok, reason? }, unreadable? }
//   PUT /api/sandbox/settings  { settings } replace them; answers like GET
import { readJson, type App } from "@pi2web/server";
import { PutSandboxSettingsBody } from "../models/schemas.ts";
import type { SandboxService } from "../services/sandbox-service.ts";

export function sandboxRoutes(app: App, sandbox: SandboxService): void {
  app.get("/api/sandbox/settings", async (c) => c.json(await sandbox.read()));
  app.put("/api/sandbox/settings", async (c) => {
    const { settings } = await readJson(c, PutSandboxSettingsBody);
    return c.json(await sandbox.replace(settings));
  });
}
