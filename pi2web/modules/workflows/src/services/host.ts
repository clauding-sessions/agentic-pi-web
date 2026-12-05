// The engine's view of the server (@pi2web/workflows host.ts): the folders a
// workflow may use are the file scope's (as /api/files), a project counts as
// trusted only with an explicit decision in pi's trust.json, and agent
// profiles come from the subagents module (handed over in src/modules.ts:
// modules do not import each other). Every part fails closed.
// Agent nodes run through agent-driver.ts (T9.3). Push (T10.1), CLI sessions
// for the Session Trigger, plugin discovery, the Pi Session node and deleting
// pruned agent sessions (T9.5) are added in index.ts.
import { stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import type { FileScope } from "@pi2web/files";
import { TrustStore, type THINKING_LEVELS } from "@pi2web/pi-config";
import type { ServerContext } from "@pi2web/server";
import { WorkflowError, type RemoteAgentHost, type WorkflowHost, type WorkflowService } from "@pi2web/workflows";
import type { PlanProfile } from "@pi2web/workflows/agent/plan";

/** A profile as the workflow routes list it (the subagents module's SubagentProfile). */
export interface AgentProfileEntry {
  name: string;
  displayName: string;
  description: string;
  color?: string;
  scope: string;
  model?: string;
  thinking?: string;
  skills?: string[];
  mcp?: "on" | "off";
  tools: string[];
  loadExtensions: boolean;
  enabled: boolean;
}

/** A profile to save ("Save as agent profile"), validated by the route. */
export interface AgentProfileDraft {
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
  thinking?: (typeof THINKING_LEVELS)[number];
  maxTurns?: number;
  inheritContext: boolean;
  runInBackground: boolean;
  promptMode: "replace" | "append";
  color?: string;
  isolation?: "worktree" | "off";
  persistSession?: boolean;
  enabled: boolean;
}

/** A refusal to save a profile whose message is written for the user (an invalid name, a file that is not a profile). */
export class ProfileRefusal extends Error {}

export interface AgentProfiles {
  /** The profiles a run in `cwd` may use; synchronous, since the engine validates synchronously. */
  list(cwd: string, projectTrusted: boolean): AgentProfileEntry[];
  /** Every configured profile, shadowed ones included. */
  sources(cwd: string): Promise<AgentProfileEntry[]>;
  /** Throws `ProfileRefusal` for what the user can fix; any other error is internal. */
  save(cwd: string, scope: "global" | "project", profile: AgentProfileDraft): Promise<{ name: string; scope: string }>;
  subagentsEnabled(): boolean;
  /** The profiles in full, as an agent node's plan reads them (prompt, resources, model). */
  planProfiles?(cwd: string, projectTrusted: boolean): PlanProfile[];
}

export interface HostParts {
  scope: FileScope;
  piAgentDir: string;
  profiles?: AgentProfiles | undefined;
}

/** The folder exists, is a directory and lies in the file scope (Pi Web's assertCwdAllowed). */
export async function assertFolderAllowed(scope: FileScope, cwd: string): Promise<void> {
  if (typeof cwd !== "string" || !isAbsolute(cwd) || cwd.includes("\0")) throw new WorkflowError("cwd_not_allowed", "The folder must be an absolute path");
  const isDirectory = await stat(cwd).then((s) => s.isDirectory(), () => false);
  if (!isDirectory) throw new WorkflowError("cwd_not_allowed", `Folder "${cwd}" does not exist`);
  if (!(await scope.allows(cwd))) {
    throw new WorkflowError("cwd_not_allowed", `Pi2Web may not work in "${cwd}"`, { description: "Open a session in the folder first" });
  }
}

export function createHost(parts: HostParts): WorkflowHost {
  const trust = new TrustStore(parts.piAgentDir);
  const isProjectTrusted = (cwd: string) => trust.decisionSync(cwd) === true;
  return {
    assertCwdAllowed: (cwd) => assertFolderAllowed(parts.scope, cwd),
    isProjectTrusted,
    agentProfiles: (cwd) =>
      (parts.profiles?.list(cwd, isProjectTrusted(cwd)) ?? []).map((profile) => ({
        name: profile.name,
        enabled: profile.enabled,
        tools: profile.tools,
        loadExtensions: profile.loadExtensions,
        ...(profile.mcp ? { mcp: profile.mcp } : {}),
      })),
    subagentsEnabled: () => parts.profiles?.subagentsEnabled() ?? false,
  };
}

/** The Remote agent node's PCs and runs (T12.5): the remote module's, read when used, since it may register after this one. */
export function remoteAgentHost(ctx: ServerContext): RemoteAgentHost {
  return {
    pcs: () => ctx.remoteTasks?.pcs() ?? [],
    run: (request, signal) =>
      ctx.remoteTasks ? ctx.remoteTasks.run(request, signal) : Promise.resolve({ status: "failed", pc: request.pc, error: "Orchestrator mode is not available." }),
  };
}

/** A project folder a workflow may live in: allowed and trusted (12 §4). Returns the resolved path. */
export async function allowedProject(service: WorkflowService, cwd: string): Promise<string> {
  const path = resolve(cwd.trim());
  await service.assertCwdAllowed(path);
  if (!service.store.isTrusted(path)) throw new WorkflowError("project_not_trusted", `The project ${path} is not trusted; trust it first`);
  return path;
}

/** The skills a session in `cwd` loads (the settings module's lister, handed over in src/modules.ts). */
export type SkillList = (cwd: string) => Promise<{ name: string; description?: string }[]>;
