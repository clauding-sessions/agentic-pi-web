// Settings › Remote, maintenance (T12.7):
//   GET  /api/remote/scripts/:name        install-runner.sh | update-runner.sh | update-pi.sh (attachment)
//   POST /api/remote/devices/:id/pi       { command: list|install|remove|update, source? } → { exitCode, output, truncated }
//   POST /api/remote/devices/:id/update   { target: runner|pi } → { exitCode, output, truncated, restart, version }
// Orders reach the PC only while its remote maintenance is on (409 with the
// runner's reason otherwise); `list` only reads.
import { PI_PACKAGE_COMMANDS, PackageSourceSchema } from "@pi2web/remote-protocol";
import { SCRIPT_NAMES } from "@pi2web/runner/maintenance";
import { fail, readJson, type App } from "@pi2web/server";
import { z } from "zod";
import { MaintenanceError, type RemoteMaintenance } from "./maintenance.ts";

export interface MaintenanceRouteDeps {
  maintenance: RemoteMaintenance;
  /** The id of an active (not revoked) device, or a 404. */
  device(id: string | undefined): string;
}

const PiBody = z
  .strictObject({ command: z.enum(PI_PACKAGE_COMMANDS), source: PackageSourceSchema.optional() })
  .refine((b) => (b.command === "install" || b.command === "remove" ? b.source !== undefined : b.command === "update" || b.source === undefined), "Install and remove need a source; list takes none.");
const UpdateBody = z.strictObject({ target: z.enum(["runner", "pi"]) });
const ScriptName = z.enum(SCRIPT_NAMES);

async function answer<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof MaintenanceError) fail(error.status, error.message);
    throw error;
  }
}

export function maintenanceRoutes(app: App, deps: MaintenanceRouteDeps): void {
  app.get("/api/remote/scripts/:name", async (c) => {
    const name = ScriptName.safeParse(c.req.param("name"));
    if (!name.success) fail(404, "No such script.");
    const script = await answer(() => deps.maintenance.script(name.data));
    c.header("Cache-Control", "no-store");
    c.header("Content-Type", "text/x-shellscript; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="${script.name}"`);
    c.header("X-Content-SHA256", script.sha256);
    return c.body(new Uint8Array(script.bytes));
  });
  app.post("/api/remote/devices/:id/pi", async (c) => {
    const id = deps.device(c.req.param("id"));
    const { command, source } = await readJson(c, PiBody);
    return c.json(await answer(() => deps.maintenance.pi(id, command, source)));
  });
  app.post("/api/remote/devices/:id/update", async (c) => {
    const id = deps.device(c.req.param("id"));
    const { target } = await readJson(c, UpdateBody);
    return c.json(await answer(() => deps.maintenance.update(id, target)));
  });
}
