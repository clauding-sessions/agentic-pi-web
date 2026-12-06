// How a profile becomes a child: the tool descriptions the parent's model
// reads, the resources a new child is written with (Pi Web's prompt plan and
// resource snapshot), and the model it starts on.
import type { SubagentInputFile } from "@pi2web/bridge";
import type { SessionState } from "@pi2web/pi-rpc";
import type { SubagentResourceSnapshot } from "@pi2web/shared/subagent";
import { THINKING_LEVELS } from "@pi2web/pi-config";
import { isThinkingLevel, type SubagentProfile } from "./profiles.ts";

const DEFAULT_TYPE = "general-purpose";

function typeList(profiles: readonly SubagentProfile[]): string {
  if (profiles.length === 0) return "No subagent profiles are currently enabled.";
  return profiles
    .map((profile) => {
      const details = [`Tools: ${profile.tools.length > 0 ? profile.tools.join(", ") : "none"}`];
      if (profile.model) details.push(`Model: ${profile.model}`);
      if (profile.thinking) details.push(`Thinking: ${profile.thinking}`);
      return `- ${profile.name}: ${profile.description} (${details.join("; ")})`;
    })
    .join("\n");
}

export function agentDescription(profiles: readonly SubagentProfile[]): string {
  return `Delegate a focused task to a configured subagent. Each subagent runs as a full, inspectable Pi session. Use background mode for independent work and foreground mode when the result is needed immediately. Foreground completion waits default to 30 minutes; set wait_timeout (seconds) for longer tasks. If the wait budget is exhausted, the child keeps running and reports its completion automatically.\n\nAvailable agent types:\n${typeList(profiles)}`;
}

export function typeDescription(profiles: readonly SubagentProfile[]): string {
  const names = profiles.map((p) => p.name);
  const hasDefault = names.some((name) => name.toLowerCase() === DEFAULT_TYPE);
  return `Configured agent profile. Available types: ${names.join(", ") || "none"}. ${hasDefault ? `Default: ${DEFAULT_TYPE}.` : "Required for a new subagent."}`;
}

/** What a new child takes from its parent (the parent's bridge reads it: subagent.prepare). */
export interface ParentShare {
  /** The parent runs Code mode, for `codemode: inherit`. */
  codemode: boolean;
  /** The parent's context as JSON text, for `inherit_context`. */
  context?: string;
  files: SubagentInputFile[];
}

/** A profile with no tools, skills or extensions: its child only talks. */
export const isChatOnly = (profile: SubagentProfile) => profile.tools.length === 0 && !profile.loadSkills && !profile.loadExtensions;

/** Why a profile starts no child: a chat-only profile cannot ask for Code mode or MCP (Pi Web refuses alike). */
export function launchRefusal(profile: SubagentProfile): string | undefined {
  if (!isChatOnly(profile)) return undefined;
  if (profile.codemode === "on") return "Code mode cannot be enabled for a chat-only subagent profile.";
  if (profile.mcp === "on") return "MCP cannot be enabled for a chat-only subagent profile.";
  return undefined;
}

const inherited = (context: string) => `The following is the active conversation context from the parent session. Use it only as background for the delegated task:\n${context}`;

/**
 * What a new child runs with. Its prompt is the profile's, appended to pi's, or pi's replaced in
 * `replace` mode and for a chat-only profile. The parent's context (`inherit_context`) goes into
 * the prompt; a chat-only child reads it with its task instead (Pi Web's prompt plan).
 */
export function launchOf(profile: SubagentProfile, share: Pick<ParentShare, "codemode" | "context"> = { codemode: false }): SubagentResourceSnapshot {
  const chatOnly = isChatOnly(profile);
  const exact = chatOnly || profile.promptMode === "replace";
  const context = share.context !== undefined && !chatOnly ? inherited(share.context) : undefined;
  // A chat-only profile stays chat-only under `inherit`; `on` is refused before (launchRefusal).
  const codemode = !chatOnly && (profile.codemode === "on" || (profile.codemode === "inherit" && share.codemode));
  return {
    version: 1,
    appendSystemPrompt: [profile.systemPrompt, ...(context ? [context] : [])],
    tools: [...profile.tools, ...(codemode ? ["codemode"] : [])],
    loadSkills: profile.loadSkills,
    loadExtensions: profile.loadExtensions,
    ...(profile.mcp === "on" ? { mcp: true as const } : {}),
    // Without `ext:` selectors, every tool the child's extensions register counts; with them, the child's bridge
    // admits only theirs (selectors that `disallowed_tools` cancelled leave an empty list, which admits none).
    ...(profile.loadExtensions && profile.extensionTools === undefined ? { allExtensionTools: true as const } : {}),
    ...(profile.loadExtensions && profile.extensionTools !== undefined ? { extensionTools: [...profile.extensionTools] } : {}),
    ...(profile.loadExtensions && profile.extensionTools !== undefined && profile.disallowedExtensionTools?.length ? { disallowedExtensionTools: [...profile.disallowedExtensionTools] } : {}),
    ...(codemode ? { codemode: true as const } : {}),
    ...(profile.loadSkills && profile.skills !== undefined ? { skills: [...profile.skills] } : {}),
    ...(profile.loadExtensions && profile.extensions !== undefined ? { extensions: [...profile.extensions] } : {}),
    // In `replace` mode the inherited context stays: it follows the profile's prompt.
    ...(exact ? { exactSystemPrompt: context ? `${profile.systemPrompt}\n\n${context}` : profile.systemPrompt } : {}),
  };
}

/** The child's first message: the task, then `input_files`' documents; a chat-only child's also the parent's context. */
export function childTask(task: string, profile: SubagentProfile, share: Pick<ParentShare, "context" | "files">): string {
  const documents = share.files.map((file) => `<document path=${JSON.stringify(file.path)}>\n${file.content}\n</document>`).join("\n\n");
  const withFiles = share.files.length > 0 ? `${task}\n\n<documents>\n${documents}\n</documents>` : task;
  return share.context !== undefined && isChatOnly(profile) ? `${withFiles}\n\n${inherited(share.context)}` : withFiles;
}

const LEVEL_SUFFIX = new RegExp(`:(${THINKING_LEVELS.join("|")})$`);

/**
 * The child's first model: the call's, else the profile's, else the parent's. A level in the call's
 * model wins; otherwise the profile's thinking, else the parent's. pi records both with the session
 * and resumes from them.
 */
export function modelArgs(requested: string | undefined, profile: SubagentProfile, parent: SessionState | undefined): string[] {
  const model = requested?.trim() || profile.model || (parent?.model ? `${parent.model.provider}/${parent.model.id}` : undefined);
  const args = model ? ["--model", model] : [];
  if (requested?.trim() && LEVEL_SUFFIX.test(requested.trim())) return args;
  const thinking = profile.thinking ?? parent?.thinkingLevel;
  return isThinkingLevel(thinking) ? [...args, "--thinking", thinking] : args;
}
