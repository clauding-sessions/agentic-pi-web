// Subagent profiles (Pi Web's lib/subagents.ts): the built-ins
// (general-purpose, explore, plan), global ones in `<agent dir>/agents/*.md`,
// and a project's in `.agents/agents/*.md` and `.pi/agents/*.md`. A project
// profile is the project's own prompt and tool grant for a child, so a run
// reads it only while pi trusts the folder; Settings lists it either way.
// The files are shared with other runtimes (pi-subagents): a save keeps the
// keys this app does not own (profile-save.ts).
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import { load as parseYaml } from "js-yaml";
import { THINKING_LEVELS } from "@pi2web/pi-config";
import { isRecord } from "@pi2web/shared/is-record";

export const SUBAGENT_CONTROL_TOOL_NAMES = ["Agent", "get_subagent_result", "steer_subagent"] as const;
export const DEFAULT_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];
export const READ_ONLY_TOOLS = ["read", "grep", "find", "ls"];
/** A profile may name `powershell`; the defaults stay portable. */
export const BUILTIN_TOOLS = new Set([...DEFAULT_TOOLS, "powershell"]);
export const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** A profile file larger than this is not read (its prompt goes on pi's command line). */
export const MAX_PROFILE_BYTES = 64 * 1024;

export type ThinkingLevel = (typeof THINKING_LEVELS)[number];
export type SubagentScope = "builtin" | "global" | "workspace" | "project";
export type SubagentWritableScope = "global" | "project";

export interface SubagentProfile {
  name: string;
  displayName: string;
  description: string;
  systemPrompt: string;
  tools: string[];
  extensionTools?: string[];
  disallowedExtensionTools?: string[];
  skills?: string[];
  extensions?: string[];
  loadSkills: boolean;
  loadExtensions: boolean;
  codemode?: "inherit" | "on" | "off";
  mcp?: "on" | "off";
  model?: string;
  thinking?: ThinkingLevel;
  maxTurns?: number;
  inheritContext: boolean;
  runInBackground: boolean;
  promptMode: "replace" | "append";
  color?: string;
  isolation?: "worktree" | "off";
  persistSession?: boolean;
  enabled: boolean;
  scope: SubagentScope;
  filePath?: string;
}

const builtin = (name: string, displayName: string, description: string, systemPrompt: string, tools: string[]): SubagentProfile => ({
  name,
  displayName,
  description,
  systemPrompt,
  tools,
  loadSkills: false,
  loadExtensions: false,
  codemode: "off",
  mcp: "off",
  promptMode: "append",
  inheritContext: false,
  runInBackground: false,
  enabled: true,
  scope: "builtin",
});

const BUILTIN_PROFILES: readonly SubagentProfile[] = [
  builtin("general-purpose", "General purpose", "Handle a focused implementation or investigation task", "Work autonomously on the delegated task. Keep the final answer concise and include important files, decisions, and remaining risks.", DEFAULT_TOOLS),
  builtin("explore", "Explore", "Quickly inspect a codebase without modifying it", "Explore the codebase to answer the delegated question. Do not modify files. Report concrete findings with file paths and relevant symbols.", READ_ONLY_TOOLS),
  builtin("plan", "Plan", "Design an implementation plan without modifying files", "Produce an implementation-ready plan for the delegated task. Inspect the repository as needed, do not modify files, and call out dependencies, risks, and verification steps.", READ_ONLY_TOOLS),
];

const FRONTMATTER_OPEN = /^(?:\uFEFF)?---[ \t]*(?:\r\n|\n|\r)/;
/** Values that are switch spellings of `skills:` / `extensions:`, not lists. */
export const OWNED_ALIAS_VALUES = new Set(["none", "all", "true", "false"]);

/** The frontmatter mapping and the body; `data` is null without a valid block. */
export function parseFrontmatter(markdown: string): { data: Record<string, unknown> | null; rest: string; hasBlock: boolean } {
  const opening = FRONTMATTER_OPEN.exec(markdown);
  if (!opening) return { data: null, rest: markdown, hasBlock: false };
  const closing = /^---[ \t]*(?:(?:\r\n|\n|\r)|$)/gm;
  closing.lastIndex = opening[0].length;
  const end = closing.exec(markdown);
  if (!end) return { data: null, rest: markdown, hasBlock: true };
  const rest = markdown.slice(end.index + end[0].length);
  try {
    const parsed = parseYaml(markdown.slice(opening[0].length, end.index).replace(/(?:\r\n|\n|\r)$/, ""));
    return { data: isRecord(parsed) ? parsed : null, rest, hasBlock: true };
  } catch {
    return { data: null, rest, hasBlock: true };
  }
}

const stringValue = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const booleanValue = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);
export const isThinkingLevel = (value: unknown): value is ThinkingLevel => typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);

export function stringList(value: unknown): string[] {
  const values: unknown[] = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  return values.map((item) => String(item).trim()).filter(Boolean);
}

/** Skill or extension names, deduplicated; empty and non-string items are dropped. */
export function nameList(value: unknown): string[] {
  const items: unknown[] = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  return [...new Set(items.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean))];
}

/** A `skills:` / `extensions:` list; undefined for none or a switch spelling. */
export function profileNameList(value: unknown): string[] | undefined {
  if (Array.isArray(value)) return nameList(value);
  if (typeof value !== "string" || OWNED_ALIAS_VALUES.has(value.trim().toLowerCase())) return undefined;
  const names = nameList(value);
  return names.length > 0 ? names : undefined;
}

function resourceSwitch(value: unknown, fallback: boolean): boolean {
  if (typeof value === "string" && ["none", "false"].includes(value.trim().toLowerCase())) return false;
  if (typeof value === "boolean") return value;
  return Array.isArray(value) || typeof value === "string" ? true : fallback;
}

function parseTools(value: unknown, fallback: readonly string[]): string[] {
  const tools = stringList(value);
  if (tools.includes("none")) return [];
  if (tools.includes("all") || tools.includes("*")) return [...DEFAULT_TOOLS];
  if (tools.length === 0) return [...fallback];
  return [...new Set(tools.filter((tool) => BUILTIN_TOOLS.has(tool)))];
}

/** `ext:name`, `ext:name/` and `ext:name/*` are one selector. */
function selectorBody(selector: string): string {
  const body = selector.slice(4).trim().replace(/\/+$/, "");
  return body.endsWith("/*") ? body.slice(0, -2) : body;
}

const extensionSelectors = (value: unknown) => [...new Set(stringList(value).filter((tool) => tool.toLowerCase().startsWith("ext:")))];

/** One profile file; undefined when it cannot be a profile. */
export function parseProfile(source: string, filePath: string, scope: SubagentScope): SubagentProfile | undefined {
  const { data, rest } = parseFrontmatter(source);
  const name = stringValue(data?.name) ?? basename(filePath, ".md");
  if (!PROFILE_NAME.test(name)) return undefined;
  const thinking = stringValue(data?.thinking);
  const maxTurns = typeof data?.max_turns === "number" ? Math.floor(data.max_turns) : undefined;
  const denied = new Set(parseTools(data?.disallowed_tools, []));
  const disallowedExtensionTools = extensionSelectors(data?.disallowed_tools);
  const deniedKeys = disallowedExtensionTools.map((tool) => selectorBody(tool).toLowerCase());
  const selectors = extensionSelectors(data?.tools);
  const extensionTools = selectors.filter((tool) => {
    const allowed = selectorBody(tool).toLowerCase();
    return !deniedKeys.some((key) => key === "*" || allowed === key || allowed.startsWith(`${key}/`));
  });
  const skills = profileNameList(data?.skills);
  const extensions = profileNameList(data?.extensions);
  const codemode = data?.codemode === "on" || data?.codemode === true ? "on" : data?.codemode === "inherit" ? "inherit" : "off";
  return {
    name,
    displayName: stringValue(data?.display_name) ?? name,
    description: stringValue(data?.description) ?? name,
    systemPrompt: rest.trim(),
    tools: parseTools(data?.tools, DEFAULT_TOOLS).filter((tool) => !denied.has(tool)),
    ...(selectors.length > 0 ? { extensionTools } : {}),
    ...(disallowedExtensionTools.length > 0 ? { disallowedExtensionTools } : {}),
    ...(skills !== undefined ? { skills } : {}),
    ...(extensions !== undefined && !extensions.includes("*") ? { extensions } : {}),
    loadSkills: resourceSwitch(data?.load_skills ?? data?.skills, false),
    loadExtensions: resourceSwitch(data?.load_extensions ?? data?.extensions, selectors.length > 0),
    codemode,
    mcp: data?.mcp === "on" || data?.mcp === true ? "on" : "off",
    ...(stringValue(data?.model) ? { model: stringValue(data?.model) } : {}),
    ...(isThinkingLevel(thinking) ? { thinking } : {}),
    ...(maxTurns && maxTurns > 0 ? { maxTurns } : {}),
    inheritContext: booleanValue(data?.inherit_context, false),
    runInBackground: booleanValue(data?.run_in_background, false),
    promptMode: data?.prompt_mode === "replace" ? "replace" : "append",
    ...(stringValue(data?.color) ? { color: stringValue(data?.color) } : {}),
    ...(data?.isolation === "worktree" || data?.isolation === "off" ? { isolation: data.isolation } : {}),
    ...(typeof data?.persist_session === "boolean" ? { persistSession: data.persist_session } : {}),
    enabled: booleanValue(data?.enabled, true),
    scope,
    filePath,
  };
}

/** Whether `target` (existing) lies inside `root` once links are followed. */
export async function insideRoot(root: string, target: string): Promise<boolean> {
  try {
    const [realRoot, realTarget] = await Promise.all([realpath(root), realpath(target)]);
    return realTarget === realRoot || realTarget.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep);
  } catch {
    return false;
  }
}

async function readDirectory(dir: string, scope: SubagentScope, cwd: string): Promise<SubagentProfile[]> {
  if (scope !== "global" && !(await insideRoot(cwd, dir))) return [];
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith(".md")).sort();
  } catch {
    return [];
  }
  const profiles: SubagentProfile[] = [];
  for (const name of names) {
    const file = join(dir, name);
    try {
      const info = await lstat(file);
      // A link could point anywhere; a project's profile must be the project's own file.
      if (!info.isFile() || info.size > MAX_PROFILE_BYTES) continue;
      const profile = parseProfile(await readFile(file, "utf8"), file, scope);
      if (profile) profiles.push(profile);
    } catch {
      // unreadable: not listed
    }
  }
  return profiles;
}

export function profileDirectories(agentDir: string, cwd: string): [string, Exclude<SubagentScope, "builtin">][] {
  return [
    [join(agentDir, "agents"), "global"],
    [join(resolve(cwd), ".agents", "agents"), "workspace"],
    [join(resolve(cwd), ".pi", "agents"), "project"],
  ];
}

/** The built-ins, each `enabled` unless switched off by name. */
export function builtInProfiles(disabled: readonly string[]): SubagentProfile[] {
  const off = new Set(disabled.map((name) => name.toLowerCase()));
  return BUILTIN_PROFILES.map((profile) => ({ ...profile, tools: [...profile.tools], enabled: !off.has(profile.name.toLowerCase()) }));
}

export interface ProfileSource {
  agentDir: string;
  disabledBuiltIns: readonly string[];
}

/** Every configured profile, shadowed ones included (Settings › Agents). */
export async function listProfileSources(source: ProfileSource, cwd: string): Promise<SubagentProfile[]> {
  const profiles = builtInProfiles(source.disabledBuiltIns);
  for (const [dir, scope] of profileDirectories(source.agentDir, cwd)) profiles.push(...(await readDirectory(dir, scope, cwd)));
  return profiles.sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** The profiles a run may use: a same-name file replaces the built-in; project files only in a trusted folder. */
export async function listProfiles(source: ProfileSource, cwd: string, projectTrusted: boolean): Promise<SubagentProfile[]> {
  const byName = new Map(builtInProfiles(source.disabledBuiltIns).map((profile) => [profile.name.toLowerCase(), profile]));
  for (const [dir, scope] of profileDirectories(source.agentDir, cwd)) {
    if (scope !== "global" && !projectTrusted) continue;
    for (const profile of await readDirectory(dir, scope, cwd)) byName.set(profile.name.toLowerCase(), profile);
  }
  return [...byName.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** `insideRoot` for the synchronous listing below. */
function insideRootSync(root: string, target: string): boolean {
  try {
    const realRoot = realpathSync(root);
    const realTarget = realpathSync(target);
    return realTarget === realRoot || realTarget.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep);
  } catch {
    return false;
  }
}

function readDirectorySync(dir: string, scope: SubagentScope, cwd: string): SubagentProfile[] {
  if (scope !== "global" && !insideRootSync(cwd, dir)) return [];
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".md")).sort();
  } catch {
    return [];
  }
  const profiles: SubagentProfile[] = [];
  for (const name of names) {
    const file = join(dir, name);
    try {
      const info = lstatSync(file);
      if (!info.isFile() || info.size > MAX_PROFILE_BYTES) continue;
      const profile = parseProfile(readFileSync(file, "utf8"), file, scope);
      if (profile) profiles.push(profile);
    } catch {
      // unreadable: not listed
    }
  }
  return profiles;
}

/**
 * `listProfiles`, read synchronously: the workflow engine checks a node's
 * profile while it validates, which is synchronous (a few small files).
 */
export function listProfilesSync(source: ProfileSource, cwd: string, projectTrusted: boolean): SubagentProfile[] {
  const byName = new Map(builtInProfiles(source.disabledBuiltIns).map((profile) => [profile.name.toLowerCase(), profile]));
  for (const [dir, scope] of profileDirectories(source.agentDir, cwd)) {
    if (scope !== "global" && !projectTrusted) continue;
    for (const profile of readDirectorySync(dir, scope, cwd)) byName.set(profile.name.toLowerCase(), profile);
  }
  return [...byName.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
}
