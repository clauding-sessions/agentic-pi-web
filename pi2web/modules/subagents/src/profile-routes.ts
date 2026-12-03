// Settings › Agents (Pi Web's app/api/subagents/profiles):
//   GET    /api/subagents/profiles?cwd=  every profile source, shadowed ones included
//   PUT    /api/subagents/profiles       { cwd, scope, profile } save a global or project profile
//   PATCH  /api/subagents/profiles       { cwd, scope, name, enabled } switch one (a built-in by name in agents/settings.json)
//   DELETE /api/subagents/profiles       { cwd, scope, name }
// The folder passes the same check as every settings request (cwd.ts).
import { z } from "zod";
import { checkedCwd, cwdChecker } from "@pi2web/module-settings/cwd";
import { readSubagentSettings, writeDisabledBuiltIn } from "@pi2web/module-settings/subagent-settings";
import { fail, readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import { deleteProfile, ProfileError, saveProfile, type ProfileInput } from "./profile-save.ts";
import { THINKING_LEVELS } from "@pi2web/pi-config";
import { listProfileSources, type ProfileSource } from "./profiles.ts";

const Cwd = z.string().min(1).max(4096);
const Name = z.string().trim().min(1).max(128);
const Writable = z.enum(["global", "project"]);
const Text = (max: number) => z.string().max(max);
const Names = z.array(z.string().max(200)).max(64);

const ProfileBody = z.object({
  name: Name,
  displayName: Text(200),
  description: Text(2_000),
  systemPrompt: Text(60_000),
  tools: Names,
  extensionTools: Names.optional(),
  disallowedExtensionTools: Names.optional(),
  skills: Names.optional(),
  extensions: Names.optional(),
  loadSkills: z.boolean(),
  loadExtensions: z.boolean(),
  codemode: z.enum(["inherit", "on", "off"]).optional(),
  mcp: z.enum(["on", "off"]).optional(),
  model: Text(300).optional(),
  thinking: z.enum(THINKING_LEVELS).optional(),
  maxTurns: z.number().int().min(0).max(10_000).optional(),
  inheritContext: z.boolean(),
  runInBackground: z.boolean(),
  promptMode: z.enum(["replace", "append"]),
  color: Text(40).optional(),
  isolation: z.enum(["worktree", "off"]).optional(),
  persistSession: z.boolean().optional(),
  enabled: z.boolean(),
});

/** A built-in's switch, the built-in list and a malformed settings file read as no switch. */
export async function profileSource(agentDir: string): Promise<ProfileSource> {
  const settings = await readSubagentSettings(agentDir).catch(() => undefined);
  return { agentDir, disabledBuiltIns: settings?.disabledBuiltIns ?? [] };
}

export function profileRoutes(app: App, ctx: ServerContext): void {
  const scope = cwdChecker(ctx);
  const agentDir = ctx.config.piAgentDir;
  const cwdOf = async (value: string) => (await checkedCwd(scope, value)) as string;
  const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ProfileError) fail(400, error.message);
      throw error;
    }
  };

  app.get("/api/subagents/profiles", async (c) => {
    const cwd = await cwdOf(readQuery(c, z.object({ cwd: Cwd })).cwd);
    c.header("Cache-Control", "no-store");
    return c.json({ profiles: await listProfileSources(await profileSource(agentDir), cwd) });
  });

  app.put("/api/subagents/profiles", async (c) => {
    const body = await readJson(c, z.object({ cwd: Cwd, scope: Writable, profile: ProfileBody }));
    const cwd = await cwdOf(body.cwd);
    return c.json({ profile: await guarded(() => saveProfile(agentDir, cwd, body.scope, body.profile as ProfileInput)) });
  });

  app.patch("/api/subagents/profiles", async (c) => {
    const body = await readJson(c, z.object({ cwd: Cwd, scope: z.enum(["builtin", "global", "project"]), name: Name, enabled: z.boolean() }));
    const cwd = await cwdOf(body.cwd);
    const sources = await listProfileSources(await profileSource(agentDir), cwd);
    const source = sources.find((p) => p.scope === body.scope && p.name.toLowerCase() === body.name.toLowerCase());
    if (!source) fail(404, "Agent profile not found");
    if (body.scope === "builtin") {
      await writeDisabledBuiltIn(agentDir, source.name, !body.enabled);
      return c.json({ profile: { ...source, enabled: body.enabled } });
    }
    const input: ProfileInput & { scope?: unknown; filePath?: unknown } = { ...source, enabled: body.enabled };
    delete input.scope;
    delete input.filePath;
    return c.json({ profile: await guarded(() => saveProfile(agentDir, cwd, body.scope as "global" | "project", input)) });
  });

  app.delete("/api/subagents/profiles", async (c) => {
    const body = await readJson(c, z.object({ cwd: Cwd, scope: Writable, name: Name }));
    const cwd = await cwdOf(body.cwd);
    await guarded(() => deleteProfile(agentDir, cwd, body.scope, body.name));
    return c.json({ ok: true });
  });
}
