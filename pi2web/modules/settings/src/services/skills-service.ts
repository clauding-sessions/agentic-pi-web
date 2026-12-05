// Settings › Skills: the skills pi loads in a folder, their
// `disable-model-invocation` switch, a skill's file or a Markdown file in its
// folder, installs and updates through the skills CLI (pinned, `--` before
// the source), the skills.sh search and the update check.
import { realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { TrustStore } from "@pi2web/pi-config";
import { ServiceError, type ServerContext } from "@pi2web/server";
import { setDisableModelInvocation } from "../models/skill-frontmatter.ts";
import type { SkillInfo } from "../models/skill-types.ts";
import { SkillLister, readRegularText, SKILL_FILE_MAX_BYTES } from "./skill-list.ts";
import { searchSkills } from "./skill-search.ts";
import { SKILLS_SH, buildSkillUpdateArgs, checkSkillUpdates } from "./skill-updates.ts";
import type { RunSkillsCli } from "./skills-cli.ts";

const MARKDOWN = /\.(md|markdown)$/i;
const CLI_TIMEOUT_MS = 120_000;

export type SkillScope = "global" | "project";

export interface SkillsServiceOptions {
  runCli: RunSkillsCli;
  fetch: typeof fetch;
}

/** Why a skill's switch could not be set: the message, and how the single-file answer reports it. */
type ToggleRefusal = { kind: "invalid" | "forbidden" | "not_found"; message: string };

export class SkillsService {
  readonly #ctx: ServerContext;
  readonly #options: SkillsServiceOptions;
  readonly #lister: SkillLister;
  readonly #trust: TrustStore;

  constructor(ctx: ServerContext, options: SkillsServiceOptions) {
    this.#ctx = ctx;
    this.#options = options;
    this.#lister = new SkillLister(ctx);
    this.#trust = new TrustStore(ctx.config.piAgentDir);
  }

  list(cwd: string) {
    return this.#lister.list(cwd);
  }

  /** Sets the switch of each listed skill file; each result names its refusal. */
  async setModelInvocation(filePaths: string[], disable: boolean) {
    const results = [];
    for (const filePath of new Set(filePaths)) {
      const refusal = await this.#toggle(filePath, disable);
      results.push(refusal ? { filePath, error: refusal.message } : { filePath });
    }
    return results;
  }

  /** The same for one file, refused as a whole. */
  async setOneModelInvocation(filePath: string, disable: boolean): Promise<void> {
    const refusal = await this.#toggle(filePath, disable);
    if (refusal) throw new ServiceError(refusal.kind, refusal.message);
  }

  /** The skill's file, or with `document` a Markdown file inside the skill's folder (after links); no refusal names a path. */
  async content(cwd: string, filePath: string, document: string | undefined): Promise<string> {
    const skill = (await this.#lister.list(cwd)).skills.find((s) => s.filePath === filePath);
    if (!skill) throw new ServiceError("not_found", "Skill not found");
    let target = skill.filePath;
    if (document !== undefined) {
      if (isAbsolute(document) || /[\\:\0]/.test(document) || document.split("/").includes("..")) throw new ServiceError("invalid", "Document path must stay inside the skill folder");
      if (!MARKDOWN.test(document)) throw new ServiceError("unsupported", "Only Markdown documents can be opened");
      const [real, base] = await Promise.all([realpath(join(skill.baseDir, document)).catch(() => undefined), realpath(skill.baseDir).catch(() => skill.baseDir)]);
      if (!real) throw new ServiceError("not_found", "Skill document not found");
      if (!within(real, base)) throw new ServiceError("forbidden", "Document is outside the skill folder");
      if (!MARKDOWN.test(real)) throw new ServiceError("unsupported", "Only Markdown documents can be opened");
      target = real;
    }
    let content: string | undefined;
    try {
      content = await readRegularText(target, SKILL_FILE_MAX_BYTES);
    } catch (error) {
      const large = error instanceof Error && error.message === "too large";
      throw new ServiceError(large ? "too_large" : "invalid", large ? "Skill document is larger than 1 MiB" : "Skill document is not a regular file");
    }
    if (content === undefined) throw new ServiceError("not_found", "Skill file not found");
    return content;
  }

  /** Installs globally, or into a trusted project (`cwd` checked by the caller); the CLI's output. */
  async install(pkg: string, scope: SkillScope, cwd: string | undefined): Promise<string> {
    const { home } = this.#ctx.config;
    let folder = home;
    if (scope === "project") {
      if (!cwd) throw new ServiceError("invalid", "cwd required for project install");
      folder = cwd;
      const trusted = await this.#trust.status(cwd, home).then((s) => s.trusted, () => false);
      if (!trusted) throw new ServiceError("forbidden", "Project resources must be trusted before installing project skills");
    }
    const args = ["add", "-y", "--agent", "pi", ...(scope === "global" ? ["-g"] : []), "--", pkg];
    const { code, output } = await this.#options.runCli(args, { cwd: folder, timeoutMs: CLI_TIMEOUT_MS });
    if (code !== 0 || !/Installation complete|Installed \d+ skill/.test(output)) throw new ServiceError("failed", output.trim().slice(-300) || "Install failed");
    return output;
  }

  /** Updates an installed skill; the skill as listed afterwards and the end of the CLI's output. */
  async update(cwd: string, pkg: string, scope: SkillScope) {
    const install = (await this.#installed(cwd, pkg, scope))?.install;
    if (!install) throw new ServiceError("not_found", "Installed skill not found");
    const args = install.canCheckForUpdates ? buildSkillUpdateArgs(install) : undefined;
    if (!args) throw new ServiceError("invalid", "This skill cannot be updated automatically");
    const { code, output } = await this.#options.runCli(args, { cwd: scope === "project" ? cwd : this.#ctx.config.home, timeoutMs: CLI_TIMEOUT_MS });
    if (code !== 0) throw new ServiceError("failed", output.trim().slice(-300) || "Update failed");
    return { skill: await this.#installed(cwd, pkg, scope), output: output.slice(-500) };
  }

  async search(query: string, limit: number) {
    try {
      return await searchSkills(this.#options.fetch, query, limit);
    } catch {
      throw new ServiceError("upstream", "skills.sh could not be reached");
    }
  }

  /** Updates of the installed skills, or of one. */
  async checkUpdates(cwd: string, only: { package: string; scope: SkillScope } | undefined) {
    const installs = (await this.#lister.list(cwd)).skills
      .flatMap((s) => (s.install ? [s.install] : []))
      .filter((i) => !only || (i.package === only.package && i.scope === only.scope));
    if (only && installs.length === 0) throw new ServiceError("not_found", "Installed skill not found");
    const githubToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    return checkSkillUpdates(installs, { fetcher: this.#options.fetch, skillsApiBase: SKILLS_SH, ...(githubToken ? { githubToken } : {}) });
  }

  async #installed(cwd: string, pkg: string, scope: string): Promise<SkillInfo | undefined> {
    return (await this.#lister.list(cwd)).skills.find((s) => s.install?.package === pkg && s.install.scope === scope);
  }

  async #toggle(filePath: string, disable: boolean): Promise<ToggleRefusal | undefined> {
    if (!MARKDOWN.test(filePath)) return { kind: "invalid", message: "Not a skill file" };
    if (!this.#lister.known.has(filePath)) return { kind: "forbidden", message: "Not a listed skill" };
    let content: string | undefined;
    try {
      content = await readRegularText(filePath);
    } catch {
      return { kind: "invalid", message: "The skill file cannot be read" };
    }
    if (content === undefined) return { kind: "not_found", message: "file not found" };
    let updated: string;
    try {
      updated = setDisableModelInvocation(content, disable);
    } catch (error) {
      return { kind: "invalid", message: error instanceof Error ? error.message : "Cannot edit this skill" };
    }
    // A skill already as asked keeps its file and mtime.
    if (updated !== content) await writeFile(filePath, updated, "utf8");
    return undefined;
  }
}

const within = (path: string, root: string) => {
  const rel = relative(root, path);
  return rel !== "" && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
};
