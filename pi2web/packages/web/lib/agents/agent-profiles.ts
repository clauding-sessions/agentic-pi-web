// Settings › Agents: a subagent profile as the editor holds it, and the rules
// the editor applies (which scopes can be written or switched, where a file
// goes, how a profile's model reference reads).
import { displayPathWithin, shortenPath } from "@/lib/files/display-path";
import type { SubagentProfile, SubagentScope, SubagentWritableScope } from "@/lib/agents/subagents";

export const TOOL_OPTIONS = ["read", "bash", "edit", "write", "grep", "find", "ls"];
export const THINKING_OPTIONS = ["", "off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** A profile as the editor changes it: where it is saved is chosen apart. */
export type EditableProfile = Omit<SubagentProfile, "scope" | "filePath">;
export type EditorMode = "view" | "edit" | "create";

export const EMPTY_PROFILE: EditableProfile = {
  name: "custom-agent",
  displayName: "Custom agent",
  description: "",
  systemPrompt: "",
  tools: ["read", "bash", "edit", "write", "grep", "find", "ls"],
  loadSkills: false,
  loadExtensions: false,
  codemode: "off",
  mcp: "off",
  promptMode: "append",
  inheritContext: false,
  runInBackground: false,
  enabled: true,
};

export function editableProfile(profile: SubagentProfile): EditableProfile {
  return {
    name: profile.name,
    displayName: profile.displayName,
    description: profile.description,
    systemPrompt: profile.systemPrompt,
    tools: [...profile.tools],
    loadSkills: profile.loadSkills,
    ...(profile.skills !== undefined ? { skills: [...profile.skills] } : {}),
    loadExtensions: profile.loadExtensions,
    codemode: profile.codemode ?? "off",
    mcp: profile.mcp ?? "off",
    ...(profile.extensions !== undefined ? { extensions: [...profile.extensions] } : {}),
    promptMode: profile.promptMode,
    ...(profile.model ? { model: profile.model } : {}),
    ...(profile.thinking ? { thinking: profile.thinking } : {}),
    ...(profile.maxTurns ? { maxTurns: profile.maxTurns } : {}),
    inheritContext: profile.inheritContext,
    runInBackground: profile.runInBackground,
    enabled: profile.enabled,
  };
}

/**
 * The model a profile reference names. It may end in pi's `:<thinking level>` (`provider/model:high`),
 * which the runtime reads as the model plus its level; a listed id that contains a colon matches whole.
 */
export function profileModelBase(reference: string, isListed: (reference: string) => boolean): string {
  if (isListed(reference)) return reference;
  const colon = reference.lastIndexOf(":");
  const level = reference.slice(colon + 1);
  return colon > 0 && level && (THINKING_OPTIONS as readonly string[]).includes(level) ? reference.slice(0, colon) : reference;
}

/** `provider/model` as the model selector takes it; a reference without a provider is a bare id. */
export function profileModelChoice(reference: string): { provider: string; modelId: string } {
  const separator = reference.indexOf("/");
  return separator < 0
    ? { provider: "", modelId: reference }
    : { provider: reference.slice(0, separator), modelId: reference.slice(separator + 1) };
}

export function profileKey(profile: Pick<SubagentProfile, "scope" | "name">): string {
  return `${profile.scope}:${profile.name}`;
}

/** The first `custom-agent`, `custom-agent-2`, … no profile has yet. */
export function newProfileName(profiles: readonly SubagentProfile[]): string {
  let name = "custom-agent";
  let suffix = 2;
  while (profiles.some((profile) => profile.name === name)) name = `custom-agent-${suffix++}`;
  return name;
}

export function duplicateProfileName(name: string, profiles: readonly SubagentProfile[]): string {
  const existing = new Set(profiles.map((profile) => profile.name.toLowerCase()));
  const base = `${name}-copy`;
  let candidate = base;
  let suffix = 2;
  while (existing.has(candidate.toLowerCase())) candidate = `${base}-${suffix++}`;
  return candidate;
}

export function isWritableScope(scope: SubagentScope): scope is SubagentWritableScope {
  return scope === "global" || scope === "project";
}

/**
 * A built-in has no file to edit, so its fields stay read-only, but its switch is
 * live: the server records the name in `agents/settings.json` instead of writing a
 * copy of the profile to disk.
 */
export function isTogglableScope(scope: SubagentScope): boolean {
  return isWritableScope(scope) || scope === "builtin";
}

/** Where a new profile will be written. */
export function newProfilePath(scope: SubagentWritableScope, name: string): string {
  return scope === "global" ? `~/.pi/agent/agents/${name || "..."}.md` : `./.pi/agents/${name || "..."}.md`;
}

export function displayProfilePath(profile: SubagentProfile, cwd: string): string | null {
  if (!profile.filePath) return null;
  return profile.scope === "project" || profile.scope === "workspace"
    ? displayPathWithin(profile.filePath, cwd)
    : shortenPath(profile.filePath);
}

/** As `buildSubagentPromptPlan()` decides: no tools, skills or extensions. */
export function isChatOnlyProfile(profile: EditableProfile): boolean {
  return profile.tools.length === 0 && !profile.loadSkills && !profile.loadExtensions;
}
