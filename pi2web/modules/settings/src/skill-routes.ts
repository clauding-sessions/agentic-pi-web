// Settings › Skills:
//   GET   /api/skills?cwd=           the skills pi loads there (skill-list.ts)
//   PATCH /api/skills                `disable-model-invocation` of listed skill files
//   GET   /api/skills/content        a listed skill's file, or a Markdown file in its folder
//   POST  /api/skills/install|update the skills CLI (pinned, `--` before the source)
//   POST  /api/skills/search|check   skills.sh, GitHub
import { realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";
import { TrustStore } from "@pi2web/pi-config";
import { readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import { checkedCwd } from "@pi2web/files";
import type { CwdChecker } from "./cwd.ts";
import { setDisableModelInvocation } from "./skill-frontmatter.ts";
import { SkillLister, readRegularText, SKILL_FILE_MAX_BYTES } from "./skill-list.ts";
import { searchSkills } from "./skill-search.ts";
import type { SkillInfo } from "./skill-types.ts";
import { SKILLS_SH, buildSkillUpdateArgs, checkSkillUpdates } from "./skill-updates.ts";
import type { RunSkillsCli } from "./skills-cli.ts";

const Cwd = z.string().min(1).max(4096);
const FilePath = z.string().min(1).max(4096);
// A source as skills.sh names it (`owner/repo@skill`, a URL, a path); never a line break or a NUL.
const Package = z.string().trim().min(1).max(500).regex(/^[^\p{Cc}]+$/u);
const Scope = z.enum(["global", "project"]);
const MARKDOWN = /\.(md|markdown)$/i;
const CLI_TIMEOUT_MS = 120_000;

export interface SkillRouteOptions {
  runCli: RunSkillsCli;
  fetch: typeof fetch;
}

const within = (path: string, root: string) => {
  const rel = relative(root, path);
  return rel !== "" && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
};

export function skillRoutes(app: App, ctx: ServerContext, cwdScope: CwdChecker, options: SkillRouteOptions): void {
  const lister = new SkillLister(ctx);
  const store = new TrustStore(ctx.config.piAgentDir);
  const cwdOf = async (value: string) => (await checkedCwd(cwdScope, value)) as string;
  const findInstalled = async (cwd: string, pkg: string, scope: string): Promise<SkillInfo | undefined> =>
    (await lister.list(cwd)).skills.find((s) => s.install?.package === pkg && s.install.scope === scope);

  app.get("/api/skills", async (c) => {
    const cwd = await cwdOf(readQuery(c, z.object({ cwd: Cwd })).cwd);
    c.header("Cache-Control", "no-store");
    return c.json(await lister.list(cwd));
  });

  const toggle = async (filePath: string, disable: boolean): Promise<string | undefined> => {
    if (!MARKDOWN.test(filePath)) return "Not a skill file";
    if (!lister.known.has(filePath)) return "Not a listed skill";
    let content: string | undefined;
    try {
      content = await readRegularText(filePath);
    } catch {
      return "The skill file cannot be read";
    }
    if (content === undefined) return "file not found";
    let updated: string;
    try {
      updated = setDisableModelInvocation(content, disable);
    } catch (error) {
      return error instanceof Error ? error.message : "Cannot edit this skill";
    }
    // A skill already as asked keeps its file and mtime.
    if (updated !== content) await writeFile(filePath, updated, "utf8");
    return undefined;
  };

  app.patch("/api/skills", async (c) => {
    const body = await readJson(c, z.union([
      z.object({ filePaths: z.array(FilePath).min(1).max(1_000), disableModelInvocation: z.boolean() }),
      z.object({ filePath: FilePath, disableModelInvocation: z.boolean() }),
    ]));
    if ("filePaths" in body) {
      const results = [];
      for (const filePath of new Set(body.filePaths)) {
        const error = await toggle(filePath, body.disableModelInvocation);
        results.push(error ? { filePath, error } : { filePath });
      }
      return c.json({ results });
    }
    const error = await toggle(body.filePath, body.disableModelInvocation);
    if (error) return c.json({ error }, error === "file not found" ? 404 : error === "Not a listed skill" ? 403 : 400);
    return c.json({ success: true });
  });

  app.get("/api/skills/content", async (c) => {
    const q = readQuery(c, z.object({ cwd: Cwd, filePath: FilePath, document: z.string().max(4096).optional() }));
    const cwd = await cwdOf(q.cwd);
    const skill = (await lister.list(cwd)).skills.find((s) => s.filePath === q.filePath);
    if (!skill) return c.json({ error: "Skill not found" }, 404);
    let target = skill.filePath;
    if (q.document !== undefined) {
      // Relative, inside the skill's folder after links, Markdown by name and by real path; no refusal names a path.
      if (isAbsolute(q.document) || /[\\:\0]/.test(q.document) || q.document.split("/").includes("..")) return c.json({ error: "Document path must stay inside the skill folder" }, 400);
      if (!MARKDOWN.test(q.document)) return c.json({ error: "Only Markdown documents can be opened" }, 415);
      const [real, base] = await Promise.all([realpath(join(skill.baseDir, q.document)).catch(() => undefined), realpath(skill.baseDir).catch(() => skill.baseDir)]);
      if (!real) return c.json({ error: "Skill document not found" }, 404);
      if (!within(real, base)) return c.json({ error: "Document is outside the skill folder" }, 403);
      if (!MARKDOWN.test(real)) return c.json({ error: "Only Markdown documents can be opened" }, 415);
      target = real;
    }
    try {
      const content = await readRegularText(target, SKILL_FILE_MAX_BYTES);
      if (content === undefined) return c.json({ error: "Skill file not found" }, 404);
      return c.json({ content });
    } catch (error) {
      const large = error instanceof Error && error.message === "too large";
      return c.json({ error: large ? "Skill document is larger than 1 MiB" : "Skill document is not a regular file" }, large ? 413 : 400);
    }
  });

  app.post("/api/skills/install", async (c) => {
    const body = await readJson(c, z.object({ package: Package, scope: Scope.default("global"), cwd: Cwd.optional() }));
    let cwd = ctx.config.home;
    if (body.scope === "project") {
      if (!body.cwd) return c.json({ error: "cwd required for project install" }, 400);
      cwd = await cwdOf(body.cwd);
      const trusted = await store.status(cwd, ctx.config.home).then((s) => s.trusted, () => false);
      if (!trusted) return c.json({ error: "Project resources must be trusted before installing project skills" }, 403);
    }
    const args = ["add", "-y", "--agent", "pi", ...(body.scope === "global" ? ["-g"] : []), "--", body.package];
    const { code, output } = await options.runCli(args, { cwd, timeoutMs: CLI_TIMEOUT_MS });
    if (code !== 0 || !/Installation complete|Installed \d+ skill/.test(output)) return c.json({ error: output.trim().slice(-300) || "Install failed" }, 500);
    return c.json({ success: true, output });
  });

  app.post("/api/skills/update", async (c) => {
    const body = await readJson(c, z.object({ cwd: Cwd, package: Package, scope: Scope }));
    const cwd = await cwdOf(body.cwd);
    const install = (await findInstalled(cwd, body.package, body.scope))?.install;
    if (!install) return c.json({ error: "Installed skill not found" }, 404);
    if (!install.canCheckForUpdates) return c.json({ error: "This skill cannot be updated automatically" }, 400);
    const args = buildSkillUpdateArgs(install);
    if (!args) return c.json({ error: "This skill cannot be updated automatically" }, 400);
    const { code, output } = await options.runCli(args, { cwd: body.scope === "project" ? cwd : ctx.config.home, timeoutMs: CLI_TIMEOUT_MS });
    if (code !== 0) return c.json({ error: output.trim().slice(-300) || "Update failed" }, 500);
    return c.json({ success: true, skill: await findInstalled(cwd, body.package, body.scope), output: output.slice(-500) });
  });

  app.post("/api/skills/search", async (c) => {
    const body = await readJson(c, z.object({ query: z.string().trim().min(1).max(200), limit: z.coerce.number().int().min(1).max(50).default(50) }));
    try {
      return c.json({ results: await searchSkills(options.fetch, body.query, body.limit) });
    } catch {
      return c.json({ error: "skills.sh could not be reached" }, 502);
    }
  });

  app.post("/api/skills/check", async (c) => {
    const body = await readJson(c, z.object({ cwd: Cwd, package: Package.optional(), scope: Scope.optional() }).refine((b) => (b.package === undefined) === (b.scope === undefined), "package and scope go together"));
    const cwd = await cwdOf(body.cwd);
    const installs = (await lister.list(cwd)).skills
      .flatMap((s) => (s.install ? [s.install] : []))
      .filter((i) => !body.package || (i.package === body.package && i.scope === body.scope));
    if (body.package && installs.length === 0) return c.json({ error: "Installed skill not found" }, 404);
    const githubToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    const updates = await checkSkillUpdates(installs, { fetcher: options.fetch, skillsApiBase: SKILLS_SH, ...(githubToken ? { githubToken } : {}) });
    return c.json({ updates });
  });
}
