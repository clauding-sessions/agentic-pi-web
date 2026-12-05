// Validation the service adds to the engine's (01 §2.3, 06 §2, 12 §5.2): credentials exist,
// agent profiles exist, and agents that untrusted trigger data reaches are flagged.

import { agentMayWrite, type PrivilegeProfile } from "./agent/privileges.ts";
import { hasFullPublicAccess, publicInputReach } from "./agent/public-input.ts";
import type { CredentialRepository } from "./credentials/store.ts";
import { buildGraph, reachableFrom } from "./graph.ts";
import type { AgentProfileSummary, WorkflowHost } from "./host.ts";
import { matchesDisplayOptions, withDefaults } from "./parameters.ts";
import type { NodeTypeRegistry } from "./registry.ts";
import type { Issue, WorkflowFile, WorkflowNode } from "./types.ts";

/** Required credentials are assigned and exist (01 §2.3 `missing_credential`). */
export function credentialIssues(registry: NodeTypeRegistry, credentials: CredentialRepository, node: WorkflowNode): Issue[] {
  const registered = registry.get(node.type);
  const declared = registered?.definition.credentials ?? [];
  if (!registered || declared.length === 0 || node.disabled) return [];
  const params = withDefaults(registered.definition.properties, node.parameters);
  const issues: Issue[] = [];
  for (const credential of declared) {
    if (!credential.required || !matchesDisplayOptions(credential.displayOptions, params)) continue;
    const reference = node.credentials?.[credential.name];
    if (!reference?.id) {
      issues.push({ nodeName: node.name, severity: "error", code: "missing_credential", message: `"${node.name}" needs a credential` });
      continue;
    }
    const summary = credentials.summary(reference.id);
    if (!summary || summary.type !== credential.name) {
      issues.push({ nodeName: node.name, severity: "error", code: "missing_credential", message: `Credential "${reference.name}" of "${node.name}" does not exist` });
    }
  }
  return issues;
}

/**
 * 06 §2, §5.2: the agent profile exists for the node's folder, and subagents are switched on when
 * the node uses them. Only fixed folders are checked; an expression is resolved when it runs.
 */
export function agentIssues(workflow: WorkflowFile, node: WorkflowNode, profiles: (cwd: string) => string[], subagentsEnabled: () => boolean): Issue[] {
  if (node.type !== "pi.agent" || node.disabled) return [];
  const issues: Issue[] = [];
  const cwd = typeof node.parameters.cwd === "string" && !node.parameters.cwd.startsWith("=") ? node.parameters.cwd.trim() : "";
  const subagentNodes = workflow.nodes.filter((candidate) => candidate.type === "pi.subagent" && !candidate.disabled
    && (workflow.connections[candidate.name]?.ai_subagent ?? []).some((targets) => targets?.some((target) => target.node === node.name)));
  const names = cwd ? profiles(cwd) : undefined;
  const profile = typeof node.parameters.agentProfile === "string" ? node.parameters.agentProfile.trim() : "";
  if (profile && names && !names.includes(profile)) {
    issues.push({ nodeName: node.name, severity: "error", code: "missing_agent_profile", message: `Agent profile "${profile}" does not exist or is switched off` });
  }
  for (const subagent of subagentNodes) {
    const name = typeof subagent.parameters.profile === "string" ? subagent.parameters.profile.trim() : "";
    if (name && names && !names.includes(name)) {
      issues.push({ nodeName: subagent.name, severity: "error", code: "missing_agent_profile", message: `Subagent profile "${name}" does not exist or is switched off` });
    }
  }
  const mode = node.parameters.subagents ?? "connected";
  if (mode !== "none" && (mode === "all" || subagentNodes.length) && !subagentsEnabled()) {
    issues.push({ nodeName: node.name, severity: "error", code: "subagents_disabled", message: "This agent uses subagents, but subagents are switched off in Settings › Agents" });
  }
  return issues;
}

function profilesOf(host: WorkflowHost, cwd: string): AgentProfileSummary[] {
  try {
    return host.agentProfiles?.(cwd) ?? [];
  } catch {
    return [];
  }
}

export function enabledProfileNames(host: WorkflowHost, cwd: string): string[] {
  return profilesOf(host, cwd).filter((profile) => profile.enabled).map((profile) => profile.name);
}

// Outside data that does not come over the public listener: an agent it reaches keeps its tools, with a warning.
const UNTRUSTED_TRIGGERS = new Set(["pi.fileTrigger", "pi.sessionTrigger"]);

export function privilegeProfile(host: WorkflowHost, name: string, cwd: string): PrivilegeProfile | undefined {
  const profile = cwd && !cwd.startsWith("=") ? profilesOf(host, cwd).find((entry) => entry.name === name && entry.enabled) : undefined;
  return profile ? { tools: profile.tools, loadExtensions: profile.loadExtensions, ...(profile.mcp ? { mcp: profile.mcp } : {}) } : undefined;
}

/**
 * 12 §5.2 and W2: an agent with write, shell or MCP access that outside data reaches. Behind public
 * data (webhook, form, chat, resume) an agent works read-only unless it is set to full tools, so
 * only that choice is flagged; file and session triggers are flagged as before.
 */
export function untrustedInputIssues(host: WorkflowHost, workflow: WorkflowFile, registry: NodeTypeRegistry): Issue[] {
  const starts = workflow.nodes.filter((node) => !node.disabled && UNTRUSTED_TRIGGERS.has(node.type)).map((node) => node.name);
  const untrusted = starts.length ? reachableFrom(buildGraph(workflow), starts) : new Set<string>();
  const publicReach = publicInputReach(workflow, registry);
  return [...workflow.nodes
    .filter((node) => node.type === "pi.agent" && !node.disabled)
    .filter((node) => untrusted.has(node.name) || (publicReach.has(node.name) && hasFullPublicAccess(node)))
    .filter((node) => agentMayWrite(workflow, node, (name, cwd) => privilegeProfile(host, name, cwd)))
    .map((node) => ({
      nodeName: node.name,
      severity: "warning" as const,
      code: "untrusted_input_to_privileged_agent" as const,
      message: publicReach.has(node.name) && hasFullPublicAccess(node)
        ? `"${node.name}" gets public data and may write or run commands; consider Read-only under "Tools with public data"`
        : `"${node.name}" gets outside data and may write or run commands; consider the Read-only tools`,
    })), ...remoteAgentIssues(workflow, untrusted, publicReach)];
}

/**
 * T12.5: what a remote PC's agent may do is set on that PC, so behind public data a Remote agent
 * runs only when its node says so (an error otherwise), and outside data reaching it is flagged.
 */
function remoteAgentIssues(workflow: WorkflowFile, untrusted: Set<string>, publicReach: Set<string>): Issue[] {
  return workflow.nodes
    .filter((node) => node.type === "pi.remoteAgent" && !node.disabled && (untrusted.has(node.name) || publicReach.has(node.name)))
    .map((node) => publicReach.has(node.name) && !hasFullPublicAccess(node)
      ? { nodeName: node.name, severity: "error" as const, code: "public_input_to_remote_agent" as const, message: `Public data reaches "${node.name}"; a Remote agent runs with it only when "With public data" is set to Run` }
      : { nodeName: node.name, severity: "warning" as const, code: "untrusted_input_to_privileged_agent" as const, message: `"${node.name}" gets outside data and runs it on a remote PC with that PC's tools` });
}
