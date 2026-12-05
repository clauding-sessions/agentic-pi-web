// What blocks activating a workflow (07 §1): validation errors, only manual triggers, a webhook
// path another active workflow uses, and agents that may write on a host without a password.
import { isTriggerType, type NodeTypeRegistry, type RegisteredNodeType } from "../registry.ts";
import type { Issue, WorkflowFile, WorkflowNode } from "../types.ts";
import type { ActiveWorkflow, TriggerManagerDependencies } from "./trigger-types.ts";
import { webhookRoutes } from "./webhook-routes.ts";

/** The workflow's enabled trigger nodes with their registered types. */
export function triggerNodesOf(registry: NodeTypeRegistry, workflow: WorkflowFile): { node: WorkflowNode; registered: RegisteredNodeType }[] {
  return workflow.nodes
    .map((node) => ({ node, registered: registry.get(node.type) }))
    .filter((entry): entry is { node: WorkflowNode; registered: RegisteredNodeType } => !entry.node.disabled && isTriggerType(entry.registered));
}

/** Issues that block activation; `active` are the workflows whose triggers run now. */
export function activationIssues(
  workflow: WorkflowFile,
  deps: Pick<TriggerManagerDependencies, "registry" | "validateForActivation" | "agentMayWrite">,
  active: ReadonlyMap<string, ActiveWorkflow>,
): Issue[] {
  const issues = deps.validateForActivation(workflow).filter((issue) => issue.severity === "error");
  const triggers = triggerNodesOf(deps.registry(), workflow);
  if (triggers.length > 0 && triggers.every(({ registered }) => registered.definition.trigger?.manualOnly)) {
    issues.push({ severity: "error", code: "no_trigger", message: "A workflow with only a Manual Trigger cannot be activated" });
  }
  for (const route of webhookRoutes(workflow, triggers, "production")) {
    for (const [otherId, other] of active) {
      if (otherId === workflow.id) continue;
      const clash = other.routes.find((candidate) => candidate.method === route.method && candidate.path === route.path);
      if (clash) {
        issues.push({
          nodeName: route.node.name,
          severity: "error",
          code: "webhook_path_conflict",
          message: `${route.method} /webhook/${route.path} is used by "${other.workflow.name}"`,
        });
      }
    }
  }
  issues.push(...unsafeExposureIssues(workflow, process.env, deps.agentMayWrite));
  return issues;
}

/**
 * The non-loopback host Pi2Web listens on without a login (12 §2.5), else undefined. Pi2Web logs in
 * with a token or a password unless P2W_AUTH=none, which the server allows on loopback only; this
 * stays as a second line.
 */
export function unprotectedHost(environment: NodeJS.ProcessEnv = process.env): string | undefined {
  if (environment.P2W_AUTH?.trim() !== "none") return undefined;
  const host = (environment.P2W_HOST ?? "").trim().toLowerCase();
  const loopback = !host || host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".localhost");
  return loopback ? undefined : host;
}

/** Activating a workflow whose agents may write or run shell commands needs a password on an exposed host (12 §2.5). */
export function unsafeExposureIssues(workflow: WorkflowFile, environment: NodeJS.ProcessEnv = process.env, mayWrite?: (workflow: WorkflowFile, node: WorkflowNode) => boolean): Issue[] {
  const host = unprotectedHost(environment);
  if (!host || environment.P2W_ALLOW_UNPROTECTED_ACTIVATION === "1") return [];
  const writing = new Set(["bash", "edit", "write", "powershell"]);
  return workflow.nodes.filter((node) => {
    if (node.disabled || (node.type !== "pi.agent" && node.type !== "pi.remoteAgent")) return false;
    if (node.type === "pi.remoteAgent" || mayWrite) return node.type === "pi.remoteAgent" || mayWrite?.(workflow, node) === true; // a Remote agent has its PC's tools (T12.5)
    const tools = node.parameters.tools ?? "configured";
    if (tools === "read-only" || tools === "none") return false;
    if (tools === "custom") {
      const list = String(node.parameters.toolList ?? "").split(/[\s,]+/).map((name) => name.trim().toLowerCase());
      return list.some((name) => writing.has(name));
    }
    return true;
  }).map((node) => ({
    nodeName: node.name,
    severity: "error" as const,
    code: "invalid_parameter" as const,
    message: `"${node.name}" may write files or run commands, and Pi2Web runs without a password on ${host} (unsafe_exposed_instance)`,
  }));
}
