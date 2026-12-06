// The skills pi loads for a folder, as pi itself finds them: a short-lived pi
// in the folder (`--no-session`, without extensions, MCP and context files)
// answers `get_commands`, whose `skill:` entries name each skill's file and
// scope. Extensions add skills only at session start, which a listing never
// runs (as in Pi Web, #1226). Project skills load only in a folder pi trusts.
// The files a listing named are the only ones the panel may edit.
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { getCommands } from "@pi2web/pi-rpc";
import { TrustStore } from "@pi2web/pi-config";
import { ServiceError, type ServerContext } from "@pi2web/server";
import { isRecord } from "@pi2web/shared/is-record";
import { isModelInvocationDisabled, readFrontmatter } from "../models/skill-frontmatter.ts";
import { annotateSkillsWithInstallInfo } from "../models/skill-lock.ts";
import type { SkillInfo } from "../models/skill-types.ts";

const SKILL_FILE_MAX_BYTES = 1024 * 1024;

/** A regular file up to 1 MiB, read without following a FIFO; undefined when missing. */
export async function readRegularText(path: string): Promise<string | undefined> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new ServiceError("invalid", "Skill document is not a regular file");
    if (info.size > SKILL_FILE_MAX_BYTES) throw new ServiceError("too_large", "Skill document is larger than 1 MiB");
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

export interface SkillsListing {
  skills: SkillInfo[];
  diagnostics: never[];
  projectResourcesLoaded: boolean;
}

export class SkillLister {
  /** Every skill file a listing named; the edit route touches nothing else. */
  readonly known = new Set<string>();
  private readonly ctx: ServerContext;

  constructor(ctx: ServerContext) {
    this.ctx = ctx;
  }

  async list(cwd: string): Promise<SkillsListing> {
    const { config, processes } = this.ctx;
    const trusted = await new TrustStore(config.piAgentDir).status(cwd, config.home).then((s) => s.trusted, () => false);
    const args = ["--no-extensions", "--no-mcp", "--no-context-files", "--no-themes", ...(trusted ? [] : ["--no-approve"])];
    const commands = await processes.inspect(cwd, args, (client) => getCommands(client, { timeoutMs: 30_000 }));
    const skills: SkillInfo[] = [];
    for (const command of commands) {
      const info = isRecord(command.sourceInfo) ? command.sourceInfo : {};
      if (command.source !== "skill" || typeof info.path !== "string" || !info.path.startsWith("/")) continue;
      const text = await readRegularText(info.path).catch(() => undefined);
      const frontmatter = text === undefined ? {} : readFrontmatter(text);
      skills.push({
        name: command.name.replace(/^skill:/, ""),
        description: command.description ?? (typeof frontmatter.description === "string" ? frontmatter.description : ""),
        filePath: info.path,
        baseDir: dirname(info.path),
        disableModelInvocation: text !== undefined && isModelInvocationDisabled(text),
        sourceInfo: {
          ...(typeof info.source === "string" ? { source: info.source } : {}),
          ...(typeof info.scope === "string" ? { scope: info.scope } : {}),
        },
      });
      this.known.add(info.path);
    }
    const annotated = annotateSkillsWithInstallInfo(skills, {
      cwd,
      agentDir: config.piAgentDir,
      homeDir: config.home || homedir(),
      projectLockPath: join(cwd, "skills-lock.json"),
    });
    return { skills: annotated, diagnostics: [], projectResourcesLoaded: trusted };
  }
}
