// Sessions a workflow runs (T9.3): an agent node's session, with its
// `pi-web:workflow-run` entry, and a workflow's builder session, with its
// `pi-web:workflow-builder` entry. The entry is written by the server before pi
// starts, and every start reads it back: the resources the node chose (as a
// subagent's snapshot), the subagents it may start, the sub-workflows it may
// call as tools, or the builder's fixed tools. Shared by the server, which
// starts the sessions, and the page, which names them. Pi Web's formats, so
// either app reopens a session alike.
import { isRecord } from "./is-record.ts";
import { parseSubagentSnapshot, SUBAGENT_CONTROL_TOOL_NAMES, type SubagentLaunch, type SubagentResolved, type SubagentResourceSnapshot } from "./subagent.ts";
import { BUILDER_SKILL } from "./workflow-builder-skill.ts";

export const WORKFLOW_RUN_META_TYPE = "pi-web:workflow-run";
export const WORKFLOW_BUILDER_META_TYPE = "pi-web:workflow-builder";

/** The builder's tools (10 §2), besides `read`. */
export const BUILDER_TOOL_NAMES = [
  "workflow_get",
  "node_types_list",
  "node_type_get",
  "agent_profiles_list",
  "models_list",
  "skills_list",
  "mcp_servers_list",
  "projects_list",
  "workflows_list",
  "credentials_list",
  "workflow_validate",
  "workflow_propose",
  "workflow_test_run",
] as const;
export type BuilderToolName = (typeof BUILDER_TOOL_NAMES)[number];

/** What a workflow agent may delegate (06 §5.2); checked when a subagent starts. */
export interface SubagentOverride {
  model?: string;
  thinking?: string;
  maxTurns?: number;
  isolation?: "off" | "worktree";
  runInBackground?: boolean;
}

export interface SubagentPolicy {
  mode: "none" | "allowed" | "all";
  /** Profile names (mode "allowed"). */
  allowed: string[];
  overrides: Record<string, SubagentOverride>;
}

/** A sub-workflow the agent may call as a tool (06 §5.3 pi.workflowTool). */
export interface WorkflowSessionTool {
  name: string;
  description: string;
  workflowId: string;
  inputSchema?: Record<string, unknown>;
  timeoutMs: number;
}

/** What the server keeps of a workflow session while its pi runs. */
export type WorkflowSessionInfo =
  | { kind: "workflow"; workflowId: string; policy: SubagentPolicy; tools: WorkflowSessionTool[] }
  | { kind: "builder"; workflowId: string };

/** A workflow run entry read back: what pi starts with. `snapshot` undefined = pi's own resources. */
export interface WorkflowRunLaunch {
  info: Extract<WorkflowSessionInfo, { kind: "workflow" }>;
  snapshot?: SubagentResourceSnapshot;
  /** MCP servers the node chose (missing: every configured one). */
  mcpServers?: string[];
}

const ALL_SUBAGENTS: SubagentPolicy = { mode: "all", allowed: [], overrides: {} };
/** As the providers accept tool names; never one of pi's, the bridge's or the builder's. */
const TOOL_NAME = /^[A-Za-z_][\w-]{0,63}$/;
const RESERVED_TOOLS: ReadonlySet<string> = new Set(["read", "bash", "edit", "write", "grep", "find", "ls", "powershell", "codemode", ...SUBAGENT_CONTROL_TOOL_NAMES, ...BUILDER_TOOL_NAMES]);
const MAX_TOOLS = 64;
const MAX_TIMEOUT_MS = 24 * 3_600_000;
const MCP_SERVER = /^[\w.-]{1,64}$/;
const ID = /^[\w-]{1,128}$/;

function names(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0) : undefined;
}

export function parseSubagentPolicy(value: unknown): SubagentPolicy {
  if (!isRecord(value)) return ALL_SUBAGENTS;
  const mode = value.mode === "none" || value.mode === "allowed" || value.mode === "all" ? value.mode : "all";
  const overrides: SubagentPolicy["overrides"] = {};
  if (isRecord(value.overrides)) {
    for (const [profile, entry] of Object.entries(value.overrides)) {
      if (!isRecord(entry)) continue;
      overrides[profile] = {
        ...(typeof entry.model === "string" && entry.model.trim() ? { model: entry.model.trim() } : {}),
        ...(typeof entry.thinking === "string" && entry.thinking ? { thinking: entry.thinking } : {}),
        ...(typeof entry.maxTurns === "number" && entry.maxTurns > 0 ? { maxTurns: Math.floor(entry.maxTurns) } : {}),
        ...(entry.isolation === "off" || entry.isolation === "worktree" ? { isolation: entry.isolation } : {}),
        ...(typeof entry.runInBackground === "boolean" ? { runInBackground: entry.runInBackground } : {}),
      };
    }
  }
  return { mode, allowed: names(value.allowed) ?? [], overrides };
}

/** The profiles a workflow agent may spawn, out of the enabled ones. */
export function allowedSubagentProfiles<T extends { name: string }>(profiles: readonly T[], policy: SubagentPolicy): T[] {
  if (policy.mode === "none") return [];
  if (policy.mode === "all") return [...profiles];
  const allowed = new Set(policy.allowed);
  return profiles.filter((profile) => allowed.has(profile.name));
}

/** The sub-workflow tools of an entry; a tool that does not read cleanly is left out, never guessed. */
function parseTools(value: unknown): WorkflowSessionTool[] {
  if (!Array.isArray(value)) return [];
  const tools: WorkflowSessionTool[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || typeof raw.name !== "string" || !TOOL_NAME.test(raw.name) || RESERVED_TOOLS.has(raw.name)) continue;
    if (typeof raw.workflowId !== "string" || !ID.test(raw.workflowId) || tools.some((tool) => tool.name === raw.name)) continue;
    const timeoutMs = typeof raw.timeoutMs === "number" && Number.isFinite(raw.timeoutMs) && raw.timeoutMs > 0 ? Math.min(Math.floor(raw.timeoutMs), MAX_TIMEOUT_MS) : 300_000;
    tools.push({
      name: raw.name,
      description: typeof raw.description === "string" ? raw.description.slice(0, 4000) : "",
      workflowId: raw.workflowId,
      ...(isRecord(raw.inputSchema) ? { inputSchema: raw.inputSchema } : {}),
      timeoutMs,
    });
    if (tools.length >= MAX_TOOLS) break;
  }
  return tools;
}

/** A workflow-run entry's data; undefined when it is no such entry, or a snapshot that does not read (never opened with the full tools). */
export function parseWorkflowRun(data: unknown): WorkflowRunLaunch | undefined {
  if (!isRecord(data) || data.version !== 1 || typeof data.workflowId !== "string") return undefined;
  const info = { kind: "workflow" as const, workflowId: data.workflowId, policy: parseSubagentPolicy(data.subagentPolicy), tools: parseTools(data.workflowTools) };
  if (data.resourceSnapshot === undefined) return { info };
  if (!isRecord(data.resourceSnapshot)) return undefined;
  // Pi Web's names for the `ext:` selectors of a workflow agent; a subagent's snapshot calls them extensionTools.
  const { extensionToolSelectors, disallowedExtensionToolSelectors, ...rest } = data.resourceSnapshot;
  const snapshot = parseSubagentSnapshot({
    ...rest,
    ...(extensionToolSelectors !== undefined ? { extensionTools: extensionToolSelectors } : {}),
    ...(disallowedExtensionToolSelectors !== undefined ? { disallowedExtensionTools: disallowedExtensionToolSelectors } : {}),
  });
  if (!snapshot) return undefined;
  const servers = data.resourceSnapshot.mcpServers;
  if (servers !== undefined && !(Array.isArray(servers) && servers.every((name) => typeof name === "string"))) return undefined;
  return { info, snapshot, ...(Array.isArray(servers) ? { mcpServers: servers as string[] } : {}) };
}

/** A builder entry's workflow id; undefined for anything else. */
export function parseWorkflowBuilder(data: unknown): string | undefined {
  return isRecord(data) && data.version === 1 && typeof data.workflowId === "string" && ID.test(data.workflowId) ? data.workflowId : undefined;
}

/** pi's tool name pattern for every tool of an MCP server (pi-mcp's createMcpToolName, without the length cap). */
export function mcpToolPattern(server: string): string {
  return `mcp__${server}__`.replace(/[^A-Za-z0-9_]/g, "_") + "*";
}

/** The bridge's variable for a chosen set of MCP servers (@pi2web/bridge ENV_MCP_SERVERS). */
export const MCP_SERVERS_ENV = "P2W_BRIDGE_MCP_SERVERS";

/**
 * pi's options for a workflow agent with a snapshot: like a subagent's (@pi2web/shared/subagent
 * `subagentLaunch`: its built-in tools, Code mode, skills and extensions by name, `ext:` selectors,
 * MCP, prompt; T9.3/3), plus the sub-workflow tools and the subagent tools when the node allows
 * subagents. A choice of MCP servers holds fail closed: pi runs with `--no-mcp` and the bridge
 * connects only the chosen servers (`MCP_SERVERS_ENV`), so another server never starts, whatever
 * the allow-list (Pi Web connected only the chosen servers too). Without a choice, pi's built-in
 * MCP connects every server; without all extensions it is loaded explicitly when the settings leave
 * it on. MCP tools are reached through `tool_search` and `mcp__*` in the allow-list. With `ext:`
 * selectors or every extension tool admitted, the built-ins are added to none
 * (`--no-builtin-tools`), and the bridge narrows the extension tools (subagent-tools.ts).
 */
export function workflowRunLaunch(run: WorkflowRunLaunch, resolved: SubagentResolved = { builtins: { mcp: true, toolSearch: true } }): SubagentLaunch {
  const { snapshot, info } = run;
  const delegate = info.policy.mode !== "none";
  const args: string[] = [];
  let env: Record<string, string> | undefined;
  let skillsText: string | undefined;
  if (snapshot) {
    const { builtins } = resolved;
    const namedSkills = snapshot.loadSkills && snapshot.skills !== undefined;
    const namedExtensions = snapshot.loadExtensions && snapshot.extensions !== undefined;
    const servers = run.mcpServers?.filter((name) => MCP_SERVER.test(name));
    // A choice of servers none of which reads cleanly is no MCP at all, never every server.
    const chosen = snapshot.mcp === true && servers !== undefined && servers.length > 0 ? servers : undefined;
    // With every extension loading, pi itself applies the user's `-builtin:mcp`; otherwise this does.
    const builtin = snapshot.mcp === true && servers === undefined && ((snapshot.loadExtensions && !namedExtensions) || builtins.mcp);
    const mcp = chosen !== undefined || builtin;
    const codemode = snapshot.codemode === true && builtins.codemode !== false;
    const tools = snapshot.tools.filter((name) => name !== "codemode" || codemode);
    const mcpTools = mcp ? [...(builtins.toolSearch ? ["tool_search"] : []), ...(chosen ? chosen.map(mcpToolPattern) : ["mcp__*"])] : [];
    if (snapshot.allExtensionTools || snapshot.extensionTools) {
      args.push("--no-builtin-tools");
      if (tools.length > 0) args.push("--tools", tools.map((name) => `+${name}`).join(","));
    } else {
      const allow = [...tools, ...info.tools.map((tool) => tool.name), ...(delegate ? SUBAGENT_CONTROL_TOOL_NAMES : []), ...mcpTools];
      args.push(...(allow.length > 0 ? ["--tools", allow.join(",")] : ["--no-tools"]));
    }
    if (!snapshot.loadSkills || namedSkills) args.push("--no-skills");
    if (!snapshot.loadExtensions || namedExtensions) {
      args.push("--no-extensions");
      for (const path of namedExtensions ? (resolved.extensionPaths ?? []) : []) args.push("-e", path);
      if (mcp && builtins.toolSearch) args.push("-e", "builtin:tool-search");
      if (builtin) args.push("-e", "builtin:mcp");
      if (codemode) args.push("-e", "builtin:codemode");
    }
    if (!builtin) args.push("--no-mcp");
    if (chosen) env = { [MCP_SERVERS_ENV]: JSON.stringify(chosen) };
    skillsText = namedSkills ? resolved.skillsText?.trim() || undefined : undefined;
  }
  if (!delegate) args.push("--exclude-tools", SUBAGENT_CONTROL_TOOL_NAMES.join(","));
  if (!snapshot) return { args, appendSystemPrompt: [] };
  const exact = snapshot.exactSystemPrompt;
  return {
    args,
    ...(env ? { env } : {}),
    ...(exact !== undefined ? { systemPrompt: skillsText ? `${exact}\n\n${skillsText}` : exact } : {}),
    // An exact prompt takes an empty append too, so pi adds no APPEND_SYSTEM.md it finds.
    appendSystemPrompt: exact !== undefined ? [""] : [...snapshot.appendSystemPrompt, ...(skillsText ? [skillsText] : [])].filter((text) => text.trim()),
  };
}

/**
 * pi's options for a builder session (10 §1): `read` and the builder tools, nothing else; no skills,
 * MCP or prompt templates, and the skill. Extensions load as in a chat, as in Pi Web (T9.3/1): their
 * models, commands and hooks work, their tools do not, because pi registers only the tools on
 * `--tools`, whoever asks (`setActiveTools` included). Extensions run in pi's process like the
 * bridge itself, so they are the person's own code, as in every chat; the person's yes before a real
 * test run guards against the model, not against them.
 */
export function builderLaunch(): SubagentLaunch {
  return {
    args: ["--tools", ["read", ...BUILDER_TOOL_NAMES].join(","), "--no-skills", "--no-mcp", "--no-prompt-templates", "--no-themes"],
    appendSystemPrompt: [BUILDER_SKILL],
  };
}
