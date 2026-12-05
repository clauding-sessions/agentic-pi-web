// Settings › Plugins:
//   GET  /api/plugins?cwd=     the packages pi loads there
//   POST /api/plugins          { action, cwd, source?, scope?, packages? } install / remove / update / enable / disable
//   POST /api/plugins/check    { cwd, source?, scope? } whether pi would update a package
// The folder passes the same check as every settings request (checkedCwd).
import { z } from "zod";
import { checkedCwd, type FileScope } from "@pi2web/files";
import { fail, readJson, readQuery, type App } from "@pi2web/server";
import type { PluginsService } from "../services/plugins-service.ts";

const Cwd = z.string().min(1).max(4096);
// A source as pi reads it (npm:, git, URL, path): never an option, a line break or a NUL.
const Source = z.string().trim().min(1).max(1_000).regex(/^[^-\p{Cc}][^\p{Cc}]*$/u, "Invalid package source");
const Scope = z.enum(["global", "project"]);
const ChangeBody = z.object({
  action: z.enum(["install", "remove", "update", "enable", "disable"]),
  cwd: Cwd,
  source: Source.optional(),
  scope: Scope.default("global"),
  packages: z.array(z.object({ source: Source, scope: Scope.default("global") })).min(1).max(500).optional(),
});
const CheckBody = z
  .object({ cwd: Cwd, source: Source.optional(), scope: Scope.optional() })
  .refine((b) => (b.source === undefined) === (b.scope === undefined), "source and scope must be provided together");

export function pluginRoutes(app: App, plugins: PluginsService, scope: FileScope): void {
  const cwdOf = async (value: string) => (await checkedCwd(scope, value)) as string;

  app.get("/api/plugins", async (c) => {
    const cwd = await cwdOf(readQuery(c, z.object({ cwd: Cwd })).cwd);
    c.header("Cache-Control", "no-store");
    return c.json(await plugins.list(cwd));
  });

  app.post("/api/plugins", async (c) => {
    const body = await readJson(c, ChangeBody);
    const cwd = await cwdOf(body.cwd);
    if (body.packages) {
      if (body.action !== "enable" && body.action !== "disable") fail(400, "packages is only supported by enable and disable");
      return c.json(await plugins.setManyEnabled(cwd, body.packages, body.action === "enable"));
    }
    return c.json(await plugins.change(cwd, body.action, body.source, body.scope));
  });

  app.post("/api/plugins/check", async (c) => {
    const body = await readJson(c, CheckBody);
    const only = body.source && body.scope ? { source: body.source, scope: body.scope } : undefined;
    return c.json({ updates: await plugins.checkUpdates(await cwdOf(body.cwd), only) });
  });
}
