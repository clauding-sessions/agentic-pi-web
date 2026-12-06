// W2 (PLAN §4): an agent that data from the public listener reaches works read-only unless its
// node says otherwise. Public data comes from nodes the public listener feeds: webhook triggers
// (Webhook, Form and Chat Trigger, plugin triggers with a webhook), a Wait node resumed by a
// webhook and a Form page; and from node types that say their output is outside data
// (`publicInput`: the IMAP, Telegram and GitHub triggers). The graph decides, not the execution's mode: a manual test run of the
// same workflow gets the same tools, and data cannot flip the choice (`noDataExpression`).

import { buildGraph, reachableFrom } from "../graph.ts";
import type { ExecuteContext, NodeProperty } from "../node-types.ts";
import type { NodeTypeRegistry } from "../registry.ts";
import type { WorkflowFile, WorkflowNode } from "../types.ts";
import type { WorkflowResourceSnapshot } from "./meta.ts";
import { planHash } from "./plan-hash.ts";
import type { AgentPlan } from "./plan.ts";

/** pi's read-only tools; everything else writes, runs commands or reaches out. */
export const READ_ONLY_TOOLS: readonly string[] = ["read", "grep", "find", "ls"];
/** The agent node parameter that lifts the restriction ("Full tools", with a warning). */
export const PUBLIC_INPUT_ACCESS = "publicInputAccess";

/** Whether the public listener feeds this node: its requests or a resume become its output. */
export function isPublicInputNode(node: WorkflowNode, registry: NodeTypeRegistry): boolean {
  if (node.disabled) return false;
  const definition = registry.get(node.type)?.definition;
  if (definition?.webhook || definition?.publicInput) return true;
  if (node.type === "core.wait") return node.parameters.resume === "webhook";
  // A Form page waits for a submission; its completion operation only answers.
  if (node.type === "core.form") return (node.parameters.operation ?? "page") !== "completion";
  return false;
}

/** Names of the nodes downstream of public data, the sources included. */
export function publicInputReach(workflow: Pick<WorkflowFile, "nodes" | "connections">, registry: NodeTypeRegistry): Set<string> {
  const sources = workflow.nodes.filter((node) => isPublicInputNode(node, registry)).map((node) => node.name);
  return sources.length ? reachableFrom(buildGraph(workflow), sources) : new Set();
}

/** Whether the node opted out of the restriction. */
export function hasFullPublicAccess(node: WorkflowNode): boolean {
  return node.parameters[PUBLIC_INPUT_ACCESS] === "full";
}

const DEFAULT_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];

/**
 * The plan with read-only tools: pi's read, grep, find and ls out of what it had; no extensions,
 * MCP, Code mode, subagents or sub-workflow tools (each can write or run something). Always a
 * snapshot, because without one pi loads every extension and MCP server. A chat-only plan stays one.
 * `restricted` is false when the plan already was that narrow.
 */
export function restrictToReadOnly(plan: AgentPlan): { plan: AgentPlan; restricted: boolean } {
  const before = plan.resourceSnapshot;
  const none = { subagentPolicy: { mode: "none" as const, allowed: [], overrides: {} }, workflowTools: [] };
  // The Chat only preset (no tools at all) is narrower than read-only already.
  if (!before && plan.toolNames?.length === 0) {
    const next = { ...plan, ...none };
    return { plan: { ...next, profileHash: planHash(next) }, restricted: plan.subagentPolicy.mode !== "none" || plan.workflowTools.length > 0 };
  }
  const wanted = before?.tools ?? plan.toolNames ?? DEFAULT_TOOLS;
  const tools = wanted.filter((name) => READ_ONLY_TOOLS.includes(name));
  const snapshot: WorkflowResourceSnapshot = {
    version: 1,
    appendSystemPrompt: before?.appendSystemPrompt ?? [],
    tools,
    loadSkills: before?.loadSkills ?? true,
    loadExtensions: false,
    ...(before?.skills !== undefined ? { skills: before.skills } : {}),
    ...(before?.exactSystemPrompt !== undefined ? { exactSystemPrompt: before.exactSystemPrompt } : {}),
  };
  // Without a snapshot pi loaded extensions and MCP, so taking them away always restricts.
  const restricted = !before
    || tools.length < wanted.length
    || before.loadExtensions || before.mcp === true || before.codemode === true
    || plan.subagentPolicy.mode !== "none"
    || plan.workflowTools.length > 0;
  const { toolNames: _toolNames, ...rest } = plan;
  const next = { ...rest, resourceSnapshot: snapshot, ...none };
  return { plan: { ...next, profileHash: planHash(next) }, restricted };
}

/** The agent node's choice; data never decides it (`noDataExpression`, read raw). */
export const PUBLIC_INPUT_PROPERTY: NodeProperty = {
  name: PUBLIC_INPUT_ACCESS,
  displayName: "Tools with public data",
  type: "options",
  default: "readOnly",
  noDataExpression: true,
  hint: "When a webhook, form, chat, mail or message reaches this agent",
  options: [
    { name: "Read-only", value: "readOnly" },
    { name: "As configured (unsafe)", value: "full" },
  ],
};

/** Whether this run works read-only because public data reaches it; such a run never keeps a session opened with more tools. */
export function isPublicInputRestricted(ctx: Pick<ExecuteContext, "node" | "reachedByPublicInput">): boolean {
  return ctx.reachedByPublicInput === true && !hasFullPublicAccess(ctx.node as WorkflowNode);
}

/** The plan this run uses: read-only behind public data, with a hint when that took something away. */
export function publicInputPlan(ctx: Pick<ExecuteContext, "node" | "reachedByPublicInput" | "addHint">, plan: AgentPlan): AgentPlan {
  if (!isPublicInputRestricted(ctx)) return plan;
  const limited = restrictToReadOnly(plan);
  if (limited.restricted) ctx.addHint("Public data reaches this agent, so it works read-only (Tools with public data)", "info");
  return limited.plan;
}
