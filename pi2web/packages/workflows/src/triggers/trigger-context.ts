// The context a trigger node gets on activation (07 §2): its parameters, emit, state and
// static data, the scheduler, credentials (P7) and an abort signal for its deactivation;
// and the execution an emit starts.
import { WorkflowError } from "../errors.ts";
import { credentialAccess } from "../http/credential-access.ts";
import type { NodeLogger } from "../node-helper-types.ts";
import type { EmitOptions, TriggerContext } from "../trigger-node-types.ts";
import { getByPath, withDefaults } from "../parameters.ts";
import type { RegisteredNodeType } from "../registry.ts";
import type { Item, WorkflowFile, WorkflowNode } from "../types.ts";
import type { Scheduler } from "./scheduler.ts";
import type { TriggerStateRepository } from "./state.ts";
import type { TriggerManagerDependencies } from "./trigger-types.ts";

/** What a trigger context needs from the trigger manager. */
export interface TriggerContextHost {
  deps: Pick<TriggerManagerDependencies, "resolveCredential" | "registry" | "saveCredentialData" | "audit" | "timezone" | "isWorkflowBusy" | "assertPathAllowed">;
  state: TriggerStateRepository;
  scheduler: Scheduler;
  /** A controller aborted when the workflow is deactivated. */
  abortController(workflowId: string): AbortController;
  emit(workflow: WorkflowFile, node: WorkflowNode, items: Item[], options: EmitOptions): Promise<string | undefined>;
}

function logger(prefix: string): NodeLogger {
  return {
    debug: () => {},
    info: (message) => console.warn(`[pi2web:workflow] ${prefix} ${message}`),
    warn: (message) => console.warn(`[pi2web:workflow] ${prefix} ${message}`),
    error: (message) => console.error(`[pi2web:workflow] ${prefix} ${message}`),
  };
}

export function createTriggerContext(host: TriggerContextHost, workflow: WorkflowFile, node: WorkflowNode, registered: RegisteredNodeType): TriggerContext {
  const { deps } = host;
  const params = withDefaults(registered.definition.properties, node.parameters);
  const owner = `${workflow.id}:${node.id}`;
  const timezone = workflow.settings.timezone ?? deps.timezone();
  const controller = host.abortController(workflow.id);
  const access = credentialAccess({
    ...(deps.resolveCredential ? { resolveCredential: deps.resolveCredential } : {}),
    registry: deps.registry,
    save: (id, data) => deps.saveCredentialData?.(id, data),
    used: (credential) => deps.audit("credential_used", { workflowId: workflow.id, data: { node: node.name, credentialId: credential.id } }),
  });
  const declared = (name: string) => {
    if (!registered.definition.credentials?.some((credential) => credential.name === name)) {
      throw new WorkflowError("invalid_parameter", `Node "${node.name}" did not declare credential "${name}"`);
    }
  };
  return {
    node,
    workflow: { id: workflow.id, name: workflow.name, active: true, timezone },
    settings: workflow.settings,
    getNodeParameter: <T>(name: string, fallback?: T) => {
      const value = name in params ? params[name] : getByPath(params, name);
      return (value === undefined ? fallback : value) as T;
    },
    emit: async (items: Item[], options: EmitOptions = {}) => host.emit(workflow, node, items, options),
    getState: () => host.state.get(workflow.id, node.id),
    setState: (patch) => {
      host.state.set(workflow.id, node.id, patch);
    },
    getStaticData: () => {
      const key = `node:${node.name}`;
      const data = workflow.staticData as Record<string, unknown>;
      if (!data[key] || typeof data[key] !== "object") data[key] = {};
      return data[key] as Record<string, unknown>;
    },
    schedule: (at, callback) => host.scheduler.add(owner, at, callback),
    isWorkflowRunning: () => deps.isWorkflowBusy(workflow.id),
    assertPathAllowed: (path) => deps.assertPathAllowed(path),
    getCredentials: async <T>(name: string) => {
      declared(name);
      return access.data(node, name).data as T;
    },
    signal: controller.signal,
    helpers: {
      httpRequest: async (options) => {
        if (options.credential) declared(options.credential);
        return access.request(node, options, controller.signal, () => {});
      },
    },
    logger: logger(`wf=${workflow.id} node=${node.name}`),
  };
}

/**
 * Starts an execution of the active `workflow` for items `node` emitted. Undefined when the
 * dedupe key was seen before or the start failed (the failure is kept as the trigger's lastError).
 */
export function startTriggeredExecution(
  run: { start: TriggerManagerDependencies["start"]; state: TriggerStateRepository; now: () => number },
  workflow: WorkflowFile,
  node: WorkflowNode,
  items: Item[],
  options: EmitOptions,
): string | undefined {
  const { state, now } = run;
  if (options.dedupeKey && state.dedupe(workflow.id, options.dedupeKey, now())) return undefined;
  try {
    const { executionId } = run.start({
      workflow: structuredClone(workflow),
      mode: "trigger",
      triggerNode: node.name,
      triggerItems: items,
      ...(options.customData ? { customData: options.customData } : {}),
    });
    if (options.dedupeKey) state.rememberDedupe(workflow.id, options.dedupeKey, executionId, now());
    state.set(workflow.id, node.id, { lastFiredAt: new Date(now()).toISOString(), lastError: undefined });
    return executionId;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    state.set(workflow.id, node.id, { lastError: message });
    console.error(`[pi2web:workflow] wf=${workflow.id} node=${node.name} could not start an execution: ${message}`);
    return undefined;
  }
}
