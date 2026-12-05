// Settings › Agents (Pi Web's app/api/subagents/profiles):
//   GET    /api/subagents/profiles?cwd=  every profile source, shadowed ones included
//   PUT    /api/subagents/profiles       { cwd, scope, profile } save a global or project profile
//   PATCH  /api/subagents/profiles       { cwd, scope, name, enabled } switch one (a built-in by name in agents/settings.json)
//   DELETE /api/subagents/profiles       { cwd, scope, name }
// The folder passes the same check as every settings request (checkedCwd).
import { checkedCwd, type FileScope } from "@pi2web/files";
import { readJson, readQuery, type App } from "@pi2web/server";
import { z } from "zod";
import { Cwd, Name, ProfileBody, Writable } from "../models/schemas.ts";
import type { ProfileInput } from "../services/profile-save.ts";
import type { ProfileService } from "../services/profile-service.ts";

export function profileRoutes(app: App, profiles: ProfileService, scope: FileScope): void {
  const cwdOf = async (value: string) => (await checkedCwd(scope, value)) as string;

  app.get("/api/subagents/profiles", async (c) => {
    const cwd = await cwdOf(readQuery(c, z.object({ cwd: Cwd })).cwd);
    c.header("Cache-Control", "no-store");
    return c.json({ profiles: await profiles.list(cwd) });
  });

  app.put("/api/subagents/profiles", async (c) => {
    const body = await readJson(c, z.object({ cwd: Cwd, scope: Writable, profile: ProfileBody }));
    return c.json({ profile: await profiles.save(await cwdOf(body.cwd), body.scope, body.profile as ProfileInput) });
  });

  app.patch("/api/subagents/profiles", async (c) => {
    const body = await readJson(c, z.object({ cwd: Cwd, scope: z.enum(["builtin", "global", "project"]), name: Name, enabled: z.boolean() }));
    return c.json({ profile: await profiles.setEnabled(await cwdOf(body.cwd), body.scope, body.name, body.enabled) });
  });

  app.delete("/api/subagents/profiles", async (c) => {
    const body = await readJson(c, z.object({ cwd: Cwd, scope: Writable, name: Name }));
    await profiles.delete(await cwdOf(body.cwd), body.scope, body.name);
    return c.json({ ok: true });
  });
}
