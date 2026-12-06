// A plugin's types as the server's registry holds them (T9.5/3): the data the
// plugin process described, and in place of each function a call into it.
// Functions the engine calls synchronously (ports, labels, webhook paths,
// migrations) are synchronous calls with a short time limit, remembered per
// parameters; a plugin process that misses it counts as stuck.
import { WorkflowError } from "../../errors.ts";
import type { HttpRequestOptions } from "../../node-helper-types.ts";
import type { CredentialTypeModule, ExecuteContext, NodeGroup, NodeProperty, NodeType, PortSpec, WaitRequest } from "../../node-types.ts";
import { resolvePorts } from "../../registry.ts";
import type { TriggerContext, TriggerHandle, TriggerImplementation, WebhookImplementation, WebhookOutcome } from "../../trigger-node-types.ts";
import type { Item, Params } from "../../types.ts";
import { ActivateAnswer, CredentialTestAnswer, DYNAMIC, ExecuteAnswer, ItemsAnswer, WebhookAnswer, type PluginCredentialTypeWire, type PluginNodeTypeWire } from "./plugin-wire.ts";
import { RpcTimeoutError, type RpcEndpoint } from "./rpc-endpoint.ts";
import { replaceContents, type ServerScopes } from "./server-scopes.ts";

/** What a proxy needs of the plugin process: its connection for this load's generation. */
export interface PluginLink {
  generation: number;
  scopes: ServerScopes;
  /** The connection; throws when the plugin process is not running. */
  rpc(): RpcEndpoint;
  /** A synchronous call ran out of time: the plugin process is stuck and starts again. */
  stuck(): void;
  syncTimeoutMs: number;
}

const CACHE_LIMIT = 500;

function syncCaller(link: PluginLink, type: string) {
  const cache = new Map<string, unknown>();
  return (method: string, params: Record<string, unknown>): unknown => {
    const key = `${method}\0${JSON.stringify(params)}`;
    if (cache.has(key)) return cache.get(key);
    let value: unknown;
    try {
      value = link.rpc().requestSync(method, { generation: link.generation, type, ...params }, link.syncTimeoutMs);
    } catch (error) {
      if (error instanceof RpcTimeoutError) link.stuck();
      throw error;
    }
    if (cache.size >= CACHE_LIMIT) cache.clear();
    cache.set(key, value);
    return value;
  };
}

export function proxyNodeType(wire: PluginNodeTypeWire, type: string, link: PluginLink): NodeType {
  const call = syncCaller(link, type);
  const ports = (direction: "inputs" | "outputs", value: PluginNodeTypeWire["inputs"]) =>
    value === DYNAMIC ? (values: Params) => call("ports", { direction, values }) as PortSpec[] : (value as PortSpec[]);
  const definition: NodeType = {
    apiVersion: 1,
    name: wire.name,
    displayName: wire.displayName,
    description: wire.description,
    icon: wire.icon,
    group: wire.group as NodeGroup[],
    ...(wire.aliases ? { aliases: wire.aliases } : {}),
    versions: wire.versions,
    defaultVersion: wire.defaultVersion,
    inputs: ports("inputs", wire.inputs),
    outputs: ports("outputs", wire.outputs),
    ...(wire.outputNames !== undefined ? { outputNames: wire.outputNames === DYNAMIC ? (values: Params) => call("ports", { direction: "outputNames", values }) as string[] : wire.outputNames } : {}),
    properties: wire.properties as unknown as NodeProperty[],
    ...(wire.credentials ? { credentials: wire.credentials as unknown as NonNullable<NodeType["credentials"]> } : {}),
    ...(wire.sideEffects !== undefined ? { sideEffects: wire.sideEffects } : {}),
    ...(wire.publicInput !== undefined ? { publicInput: wire.publicInput } : {}),
    ...(wire.migrate ? { migrate: (values: Params, fromVersion: number) => call("migrate", { values, fromVersion }) as Params } : {}),
  };
  if (wire.execute) definition.execute = (ctx) => run(link, type, definition, ctx, "execute");
  if (wire.dryRun) definition.dryRun = (ctx) => run(link, type, definition, ctx, "dryRun");
  if (wire.trigger) definition.trigger = proxyTrigger(wire.trigger, type, link);
  if (wire.webhook) definition.webhook = proxyWebhook(type, link, call);
  return definition;
}

async function run(link: PluginLink, type: string, definition: NodeType, ctx: ExecuteContext, mode: "execute" | "dryRun"): Promise<Item[][]> {
  const mainInputs = Math.max(1, resolvePorts(definition, ctx.node.parameters, "inputs").filter((port) => port.type === "main").length);
  const inputs = Array.from({ length: mainInputs }, (_, index) => ctx.getInputData(index));
  // getInputData answers [] for an input without data; the count tells the two apart.
  for (let index = ctx.getInputCount(); index < inputs.length; index++) if (inputs[index]?.length === 0) inputs[index] = null as unknown as Item[];
  const snapshot = {
    node: ctx.node,
    workflow: ctx.workflow,
    execution: ctx.execution,
    runIndex: ctx.runIndex,
    inputs,
    ...(ctx.getResumeData() !== undefined ? { resumeData: ctx.getResumeData() } : {}),
    ...(ctx.reachedByPublicInput !== undefined ? { reachedByPublicInput: ctx.reachedByPublicInput } : {}),
  };
  const scope = link.scopes.open({ kind: "execute", ctx });
  try {
    const answer = ExecuteAnswer.parse(await link.rpc().request("execute", { generation: link.generation, type, mode, scope, snapshot }, { signal: ctx.signal }));
    for (const [which, data] of Object.entries(answer.staticData ?? {})) {
      if (which === "global" || which === "node") replaceContents(ctx.getStaticData(which), data);
    }
    if (answer.nodeContext) replaceContents(ctx.getNodeContext(), answer.nodeContext);
    if (answer.wait) ctx.putExecutionToWait(answer.wait as unknown as WaitRequest);
    return (answer.outputs ?? []) as Item[][];
  } finally {
    link.scopes.close(scope);
  }
}

function proxyTrigger(wire: NonNullable<PluginNodeTypeWire["trigger"]>, type: string, link: PluginLink): TriggerImplementation {
  const trigger: TriggerImplementation = {
    ...(wire.manualOnly !== undefined ? { manualOnly: wire.manualOnly } : {}),
    ...(wire.invokedOnly !== undefined ? { invokedOnly: wire.invokedOnly } : {}),
  };
  if (wire.manualTrigger) {
    trigger.manualTrigger = async (ctx) => {
      const scope = link.scopes.open({ kind: "manual", ctx });
      try {
        const snapshot = { node: ctx.node, workflow: ctx.workflow };
        return ItemsAnswer.parse(await link.rpc().request("manualTrigger", { generation: link.generation, type, scope, snapshot })) as Item[];
      } finally {
        link.scopes.close(scope);
      }
    };
  }
  if (wire.activate) trigger.activate = (ctx) => activate(link, type, ctx);
  return trigger;
}

async function activate(link: PluginLink, type: string, ctx: TriggerContext): Promise<TriggerHandle> {
  const scope = link.scopes.open({ kind: "trigger", ctx });
  const rpc = link.rpc();
  const abort = () => rpc.notify("trigger.abort", { scope });
  ctx.signal.addEventListener("abort", abort, { once: true });
  let answer: { handle: number; nextRunAt: boolean };
  try {
    const snapshot = { node: ctx.node, workflow: ctx.workflow, settings: ctx.settings };
    answer = ActivateAnswer.parse(await rpc.request("activate", { generation: link.generation, type, scope, snapshot }));
  } catch (error) {
    ctx.signal.removeEventListener("abort", abort);
    link.scopes.close(scope);
    throw error;
  }
  const { handle } = answer;
  return {
    deactivate: async () => {
      ctx.signal.removeEventListener("abort", abort);
      try {
        // A plugin process that stopped has nothing left to deactivate.
        if (!rpc.closed) await rpc.request("deactivate", { handle }, { timeoutMs: 30_000 });
      } finally {
        link.scopes.close(scope);
      }
    },
    ...(answer.nextRunAt ? {
      nextRunAt: () => {
        if (rpc.closed) return undefined;
        try {
          const next = rpc.requestSync("nextRunAt", { handle }, link.syncTimeoutMs);
          return typeof next === "string" ? next : undefined;
        } catch (error) {
          if (error instanceof RpcTimeoutError) link.stuck();
          return undefined;
        }
      },
    } : {}),
  };
}

function proxyWebhook(type: string, link: PluginLink, call: (method: string, params: Record<string, unknown>) => unknown): WebhookImplementation {
  return {
    methods: (values) => call("webhookInfo", { what: "methods", values }) as string[],
    path: (node, values) => call("webhookInfo", { what: "path", node, values }) as string,
    responseMode: (values) => call("webhookInfo", { what: "responseMode", values }) as ReturnType<WebhookImplementation["responseMode"]>,
    handle: async (ctx, request) => {
      const scope = link.scopes.open({ kind: "webhook", ctx });
      try {
        const snapshot = { node: ctx.node, workflow: ctx.workflow };
        return WebhookAnswer.parse(await link.rpc().request("webhookHandle", { generation: link.generation, type, scope, snapshot, request })) as WebhookOutcome;
      } finally {
        link.scopes.close(scope);
      }
    },
  };
}

export function proxyCredentialType(wire: PluginCredentialTypeWire, type: string, link: PluginLink): CredentialTypeModule {
  const module: CredentialTypeModule = {
    apiVersion: 1,
    name: wire.name,
    displayName: wire.displayName,
    ...(wire.description !== undefined ? { description: wire.description } : {}),
    ...(wire.icon !== undefined ? { icon: wire.icon } : {}),
    ...(wire.documentationUrl !== undefined ? { documentationUrl: wire.documentationUrl } : {}),
    properties: wire.properties as unknown as NodeProperty[],
    ...(wire.extends ? { extends: wire.extends } : {}),
    ...(wire.oauth2 ? { oauth2: wire.oauth2 as unknown as NonNullable<CredentialTypeModule["oauth2"]> } : {}),
  };
  if (wire.authenticate) {
    module.authenticate = async (data, request) =>
      (await link.rpc().request("credAuthenticate", { generation: link.generation, type, data, request })) as HttpRequestOptions;
  }
  if (wire.test === "function") {
    module.test = async (data, ctx) => {
      const scope = link.scopes.open({ kind: "credential", http: (options) => ctx.httpRequest(options) });
      try {
        return CredentialTestAnswer.parse(await link.rpc().request("credTest", { generation: link.generation, type, data, scope }));
      } finally {
        link.scopes.close(scope);
      }
    };
  } else if (wire.test) {
    module.test = { request: wire.test.request as unknown as HttpRequestOptions };
  }
  return module;
}

/** The error a proxy throws when the plugin process is not running. */
export const notRunning = () => new WorkflowError("plugin_unavailable", "The workflow plugin process is not running");
