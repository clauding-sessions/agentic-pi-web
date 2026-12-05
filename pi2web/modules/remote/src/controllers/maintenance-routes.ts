// Settings › Remote, maintenance (T12.7):
//   GET  /api/remote/scripts/:name        install-runner.sh | update-runner.sh | update-pi.sh (attachment)
//   POST /api/remote/devices/:id/pi       { command: list|install|remove|update, source? } → { exitCode, output, truncated }
//   POST /api/remote/devices/:id/update   { target: runner|pi } → { exitCode, output, truncated, restart, version }
// Orders reach the PC only while its remote maintenance is on (409 with the
// runner's reason otherwise); `list` only reads.
import { fail, readJson, type App } from "@pi2web/server";
import { PiBody, ScriptNameSchema, UpdateBody } from "../models/schemas.ts";
import type { RemoteService } from "../services/remote-service.ts";
import { idParam } from "./id-param.ts";

export function maintenanceRoutes(app: App, remote: RemoteService): void {
  const device = (value: string | undefined) => remote.activeDevice(idParam(value));

  app.get("/api/remote/scripts/:name", async (c) => {
    const name = ScriptNameSchema.safeParse(c.req.param("name"));
    if (!name.success) fail(404, "No such script.");
    const script = await remote.maintenance.script(name.data);
    c.header("Cache-Control", "no-store");
    c.header("Content-Type", "text/x-shellscript; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="${script.name}"`);
    c.header("X-Content-SHA256", script.sha256);
    return c.body(new Uint8Array(script.bytes));
  });

  app.post("/api/remote/devices/:id/pi", async (c) => {
    const id = device(c.req.param("id"));
    const { command, source } = await readJson(c, PiBody);
    return c.json(await remote.maintenance.pi(id, command, source));
  });

  app.post("/api/remote/devices/:id/update", async (c) => {
    const id = device(c.req.param("id"));
    const { target } = await readJson(c, UpdateBody);
    return c.json(await remote.maintenance.update(id, target));
  });
}
