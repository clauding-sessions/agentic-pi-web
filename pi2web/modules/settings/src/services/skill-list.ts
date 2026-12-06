// The skills pi loads for a folder, as pi itself finds them (T14.5, T6.3/1):
// pi's resolver and skill loader in the control process's bridge, packages'
// skills included, with pi's diagnostics (an invalid name, a collision) and
// the packages not installed yet. Extensions add skills only at session start,
// which a listing never runs (as in Pi Web, #1226). Project skills load only
// in a folder pi trusts. The files a listing named are the only ones the panel may edit.
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { TrustStore } from "@pi2web/pi-config";
import { piSkills, ServiceError, type ServerContext } from "@pi2web/server";
import { annotateSkillsWithInstallInfo } from "../models/skill-lock.ts";
import type { SkillInfo } from "../models/skill-types.ts";
import type { SkillsAnswer } from "@pi2web/bridge";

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
  diagnostics: SkillsAnswer["diagnostics"];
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
    const listed = await piSkills(processes, { cwd, trusted });
    const skills: SkillInfo[] = listed.skills.filter((skill) => skill.filePath.startsWith("/"));
    for (const skill of skills) this.known.add(skill.filePath);
    const diagnostics = [
      ...listed.diagnostics,
      ...listed.missing.map((source) => ({ type: "warning" as const, message: `The package ${source} is not installed; its skills are not listed.` })),
    ];
    const annotated = annotateSkillsWithInstallInfo(skills, {
      cwd,
      agentDir: config.piAgentDir,
      homeDir: config.home || homedir(),
      projectLockPath: join(cwd, "skills-lock.json"),
    });
    return { skills: annotated, diagnostics, projectResourcesLoaded: trusted };
  }
}
