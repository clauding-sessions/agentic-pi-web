// Saving and deleting a profile file (Pi Web's saveSubagentProfile). The UI
// owns the keys in MANAGED_KEYS; every other frontmatter key, and foreign
// `ext:` tool selectors, belong to whichever runtime reads the file and are
// carried through. A file whose frontmatter cannot be read is never
// overwritten. Written atomically with 0600.
import { randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { dump as stringifyYaml } from "js-yaml";
import { BUILTIN_TOOLS, insideRoot, isThinkingLevel, MAX_PROFILE_BYTES, nameList, OWNED_ALIAS_VALUES, parseFrontmatter, parseProfile, PROFILE_NAME, profileNameList, stringList, type SubagentProfile, type SubagentWritableScope } from "./profiles.ts";

export class ProfileError extends Error {}

const MANAGED_KEYS = new Set(["description", "display_name", "tools", "load_skills", "load_extensions", "codemode", "mcp", "enabled", "inherit_context", "run_in_background", "model", "thinking", "max_turns", "prompt_mode", "color", "isolation", "persist_session"]);

export type ProfileInput = Omit<SubagentProfile, "scope" | "filePath">;

function profileName(name: string): string {
  const trimmed = name.trim();
  if (!PROFILE_NAME.test(trimmed) || trimmed.length > 128) throw new ProfileError("Agent name may contain only letters, numbers, dots, underscores, and hyphens");
  return trimmed;
}

/** The folder a scope writes to; a project folder must stay inside the project once links are followed. */
async function writableDirectory(agentDir: string, cwd: string, scope: SubagentWritableScope): Promise<string> {
  if (scope === "global") return join(agentDir, "agents");
  const dir = join(resolve(cwd), ".pi", "agents");
  let existing = dir;
  while (!(await lstat(existing).then(() => true, () => false))) {
    const parent = dirname(existing);
    if (parent === existing) throw new ProfileError("Agent profile directory is outside the project root");
    existing = parent;
  }
  if (!(await insideRoot(cwd, existing))) throw new ProfileError("Agent profile directory is outside the project root");
  return dir;
}

async function storedFrontmatter(file: string): Promise<Record<string, unknown>> {
  let source: string;
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > MAX_PROFILE_BYTES) throw new ProfileError("Cannot save agent profile: the existing file is not a profile");
    source = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error instanceof ProfileError ? error : new ProfileError("Cannot save agent profile: the existing file cannot be read");
  }
  const { data, hasBlock } = parseFrontmatter(source);
  if (data) return data;
  if (hasBlock) throw new ProfileError("Cannot save agent profile: existing frontmatter is invalid");
  return {};
}

/** Keeps `skills:` / `extensions:` in step with the switch while they hold a switch; a list stays as written. */
function syncAlias(frontmatter: Record<string, unknown>, alias: string, stored: unknown, flag: boolean): void {
  const owned = stored === undefined || typeof stored === "boolean" || (typeof stored === "string" && OWNED_ALIAS_VALUES.has(stored.trim().toLowerCase()));
  if (owned) frontmatter[alias] = flag;
}

export async function saveProfile(agentDir: string, cwd: string, scope: SubagentWritableScope, profile: ProfileInput): Promise<SubagentProfile> {
  const name = profileName(profile.name);
  if (profile.thinking !== undefined && !isThinkingLevel(profile.thinking)) throw new ProfileError(`Invalid thinking level: ${String(profile.thinking)}`);
  if (profile.maxTurns !== undefined && (!Number.isFinite(profile.maxTurns) || profile.maxTurns < 0)) throw new ProfileError("Max turns must be a non-negative number");
  const tools = [...new Set(profile.tools.filter((tool) => BUILTIN_TOOLS.has(tool)))];
  const extensionTools = [...new Set(profile.extensionTools ?? [])].filter((tool) => tool.toLowerCase().startsWith("ext:"));
  const dir = await writableDirectory(agentDir, cwd, scope);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (scope === "project" && !(await insideRoot(cwd, dir))) throw new ProfileError("Agent profile directory is outside the project root");
  const file = join(dir, `${name}.md`);
  const stored = await storedFrontmatter(file);
  const mcp = profile.mcp ?? (stored.mcp === "on" || stored.mcp === true ? "on" : "off");
  const loadSkills = profile.loadSkills === true;
  const loadExtensions = profile.loadExtensions === true;
  const selectorsKept = stringList(stored.tools).filter((tool) => tool.toLowerCase().startsWith("ext:") && !extensionTools.some((own) => own.toLowerCase() === tool.toLowerCase()));
  const allTools = [...tools, ...extensionTools, ...selectorsKept];
  const managed: Record<string, unknown> = {
    description: profile.description.trim() || name,
    display_name: profile.displayName.trim() || name,
    tools: allTools.length > 0 ? allTools.join(", ") : "none",
    load_skills: loadSkills,
    load_extensions: loadExtensions,
    codemode: profile.codemode ?? "off",
    // Written once on, or once the file names it.
    ...(mcp === "on" || stored.mcp !== undefined ? { mcp } : {}),
    enabled: profile.enabled,
    inherit_context: profile.inheritContext,
    run_in_background: profile.runInBackground,
    prompt_mode: profile.promptMode === "replace" ? "replace" : "append",
  };
  const skills = profile.skills === undefined ? profileNameList(stored.skills) : nameList(profile.skills);
  if (skills !== undefined) {
    const storedSkills = profileNameList(stored.skills);
    managed.skills = storedSkills && JSON.stringify(storedSkills) === JSON.stringify(skills) ? stored.skills : skills;
  } else syncAlias(managed, "skills", stored.skills, loadSkills);
  syncAlias(managed, "extensions", stored.extensions, loadExtensions);
  const model = profile.model?.trim();
  const maxTurns = profile.maxTurns && profile.maxTurns > 0 ? Math.floor(profile.maxTurns) : undefined;
  if (model) managed.model = model;
  if (profile.thinking) managed.thinking = profile.thinking;
  if (maxTurns) managed.max_turns = maxTurns;
  if (profile.color?.trim()) managed.color = profile.color.trim();
  if (profile.isolation) managed.isolation = profile.isolation;
  if (profile.persistSession !== undefined) managed.persist_session = profile.persistSession;
  const frontmatter: Record<string, unknown> = { ...managed };
  for (const [key, value] of Object.entries(stored)) if (!MANAGED_KEYS.has(key) && !(key in frontmatter)) frontmatter[key] = value;
  const text = `---\n${stringifyYaml(frontmatter, { noRefs: true, lineWidth: 1000 }).trimEnd()}\n---\n\n${profile.systemPrompt.trim()}\n`;
  if (Buffer.byteLength(text) > MAX_PROFILE_BYTES) throw new ProfileError("The agent profile is too large");
  const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, text, { mode: 0o600, flag: "wx" });
    await rename(temporary, file);
  } catch {
    await rm(temporary, { force: true });
    throw new ProfileError("The agent profile could not be saved");
  }
  const saved = parseProfile(text, file, scope);
  if (!saved) throw new ProfileError("The agent profile could not be saved");
  return saved;
}

export async function deleteProfile(agentDir: string, cwd: string, scope: SubagentWritableScope, name: string): Promise<void> {
  const file = join(await writableDirectory(agentDir, cwd, scope), `${profileName(name)}.md`);
  const info = await lstat(file).catch(() => undefined);
  if (info?.isFile()) await rm(file);
}
