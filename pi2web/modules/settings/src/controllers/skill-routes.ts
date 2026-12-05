// Settings › Skills:
//   GET   /api/skills?cwd=           the skills pi loads there (skill-list.ts)
//   PATCH /api/skills                `disable-model-invocation` of listed skill files
//   GET   /api/skills/content        a listed skill's file, or a Markdown file in its folder
//   POST  /api/skills/install|update the skills CLI
//   POST  /api/skills/search|check   skills.sh, GitHub
// The folder passes the same check as every settings request (checkedCwd).
import { z } from "zod";
import { checkedCwd, type FileScope } from "@pi2web/files";
import { readJson, readQuery, type App } from "@pi2web/server";
import type { SkillsService } from "../services/skills-service.ts";

const Cwd = z.string().min(1).max(4096);
const FilePath = z.string().min(1).max(4096);
// A source as skills.sh names it (`owner/repo@skill`, a URL, a path); never a line break or a NUL.
const Package = z.string().trim().min(1).max(500).regex(/^[^\p{Cc}]+$/u);
const Scope = z.enum(["global", "project"]);

export function skillRoutes(app: App, skills: SkillsService, scope: FileScope): void {
  const cwdOf = async (value: string) => (await checkedCwd(scope, value)) as string;

  app.get("/api/skills", async (c) => {
    const cwd = await cwdOf(readQuery(c, z.object({ cwd: Cwd })).cwd);
    c.header("Cache-Control", "no-store");
    return c.json(await skills.list(cwd));
  });

  app.patch("/api/skills", async (c) => {
    const body = await readJson(c, z.union([
      z.object({ filePaths: z.array(FilePath).min(1).max(1_000), disableModelInvocation: z.boolean() }),
      z.object({ filePath: FilePath, disableModelInvocation: z.boolean() }),
    ]));
    if ("filePaths" in body) return c.json({ results: await skills.setModelInvocation(body.filePaths, body.disableModelInvocation) });
    await skills.setOneModelInvocation(body.filePath, body.disableModelInvocation);
    return c.json({ success: true });
  });

  app.get("/api/skills/content", async (c) => {
    const q = readQuery(c, z.object({ cwd: Cwd, filePath: FilePath, document: z.string().max(4096).optional() }));
    return c.json({ content: await skills.content(await cwdOf(q.cwd), q.filePath, q.document) });
  });

  app.post("/api/skills/install", async (c) => {
    const body = await readJson(c, z.object({ package: Package, scope: Scope.default("global"), cwd: Cwd.optional() }));
    const cwd = body.scope === "project" && body.cwd ? await cwdOf(body.cwd) : undefined;
    return c.json({ success: true, output: await skills.install(body.package, body.scope, cwd) });
  });

  app.post("/api/skills/update", async (c) => {
    const body = await readJson(c, z.object({ cwd: Cwd, package: Package, scope: Scope }));
    return c.json({ success: true, ...(await skills.update(await cwdOf(body.cwd), body.package, body.scope)) });
  });

  app.post("/api/skills/search", async (c) => {
    const body = await readJson(c, z.object({ query: z.string().trim().min(1).max(200), limit: z.coerce.number().int().min(1).max(50).default(50) }));
    return c.json({ results: await skills.search(body.query, body.limit) });
  });

  app.post("/api/skills/check", async (c) => {
    const body = await readJson(c, z.object({ cwd: Cwd, package: Package.optional(), scope: Scope.optional() }).refine((b) => (b.package === undefined) === (b.scope === undefined), "package and scope go together"));
    const only = body.package && body.scope ? { package: body.package, scope: body.scope } : undefined;
    return c.json({ updates: await skills.checkUpdates(await cwdOf(body.cwd), only) });
  });
}
