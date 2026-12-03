// How a profile becomes a child: the tool descriptions the parent's model
// reads, the resources a new child is written with (Pi Web's prompt plan and
// resource snapshot), and the model it starts on.
import type { SessionState } from "@pi2web/pi-rpc";
import type { SubagentResourceSnapshot } from "@pi2web/shared/subagent";
import { THINKING_LEVELS } from "@pi2web/pi-config";
import type { SubagentProfile } from "./profiles.ts";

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

/**
 * What a new child runs with. Its prompt is the profile's, appended to pi's, or pi's replaced in
 * `replace` mode and for a profile with no tools, skills or extensions (a chat-only child).
 */
export function launchOf(profile: SubagentProfile): SubagentResourceSnapshot {
  const chatOnly = profile.tools.length === 0 && !profile.loadSkills && !profile.loadExtensions;
  const exact = chatOnly || profile.promptMode === "replace";
  return {
    version: 1,
    appendSystemPrompt: [profile.systemPrompt],
    tools: [...profile.tools],
    loadSkills: profile.loadSkills,
    loadExtensions: profile.loadExtensions,
    ...(profile.mcp === "on" ? { mcp: true as const } : {}),
    // Without `ext:` selectors, every tool the child's extensions register counts.
    ...(profile.loadExtensions && !(profile.extensionTools?.length) ? { allExtensionTools: true as const } : {}),
    ...(exact ? { exactSystemPrompt: profile.systemPrompt } : {}),
  };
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
  return thinking && (THINKING_LEVELS as readonly string[]).includes(thinking) ? [...args, "--thinking", thinking] : args;
}
