// The plugin process (T9.5/3, W4): loads the workflow plugins with the same
// loader the server used, describes their types to the server and runs their
// code on its behalf. A crash or an endless loop here ends this process, not
// the server; the server starts it again (plugin-process.ts). Each load is a
// generation of its own, so a run that started before a reload keeps its code.
import { WorkflowError } from "../../errors.ts";
import type { CredentialTypeModule, NodeType } from "../../node-types.ts";
import { NodeTypeRegistry } from "../../registry.ts";
import type { WebhookRequestData } from "../../trigger-node-types.ts";
import type { Params, WorkflowNode } from "../../types.ts";
import { loadWorkflowPlugin } from "../loader.ts";
import { ChildWait, childExecuteContext, childManualContext, childTriggerContext, childWebhookContext, type ExecuteSnapshot, type TriggerSnapshot } from "./child-contexts.ts";
import { DYNAMIC, type LoadAnswer, type PluginCredentialTypeWire, type PluginNodeTypeWire } from "./plugin-wire.ts";
import { RpcEndpoint } from "./rpc-endpoint.ts";

const rpc = new RpcEndpoint("plugin");
rpc.onClose(() => process.exit(0));

const generations = new Map<number, NodeTypeRegistry>();
const triggers = new Map<number, { deactivate(): unknown; nextRunAt?(): string | undefined }>();
/** Each active trigger's signal, by its scope: the server aborts it when it deactivates the workflow. */
const aborts = new Map<number, AbortController>();
const callbacks = new Map<number, () => void>();
let nextHandle = 1;

type TypeRef = { generation: number; type: string };

function nodeType({ generation, type }: TypeRef): NodeType {
  const definition = generations.get(generation)?.get(type)?.definition;
  if (!definition) throw new WorkflowError("unknown_node_type", `The plugin process has no node type "${type}"`);
  return definition;
}

function credentialModule({ generation, type }: TypeRef): CredentialTypeModule {
  const module = generations.get(generation)?.credentialModule(type);
  if (!module) throw new WorkflowError("missing_credential", `The plugin process has no credential type "${type}"`);
  return module;
}

function describeNodeType(definition: NodeType): PluginNodeTypeWire {
  const ports = (value: NodeType["inputs"]) => (typeof value === "function" ? DYNAMIC : value);
  const trigger = definition.trigger;
  return {
    name: definition.name,
    displayName: definition.displayName,
    description: definition.description,
    icon: definition.icon,
    group: [...definition.group],
    ...(definition.aliases ? { aliases: [...definition.aliases] } : {}),
    versions: [...definition.versions],
    defaultVersion: definition.defaultVersion,
    inputs: ports(definition.inputs),
    outputs: ports(definition.outputs),
    ...(definition.outputNames !== undefined ? { outputNames: typeof definition.outputNames === "function" ? DYNAMIC : definition.outputNames } : {}),
    properties: structuredClone(definition.properties) as unknown as Record<string, unknown>[],
    ...(definition.credentials ? { credentials: structuredClone(definition.credentials) as unknown as Record<string, unknown>[] } : {}),
    ...(definition.sideEffects !== undefined ? { sideEffects: definition.sideEffects } : {}),
    ...(definition.publicInput !== undefined ? { publicInput: definition.publicInput } : {}),
    execute: typeof definition.execute === "function",
    dryRun: typeof definition.dryRun === "function",
    migrate: typeof definition.migrate === "function",
    ...(trigger ? {
      trigger: {
        activate: typeof trigger.activate === "function",
        manualTrigger: typeof trigger.manualTrigger === "function",
        ...(trigger.manualOnly !== undefined ? { manualOnly: trigger.manualOnly } : {}),
        ...(trigger.invokedOnly !== undefined ? { invokedOnly: trigger.invokedOnly } : {}),
      },
    } : {}),
    webhook: Boolean(definition.webhook),
  };
}

function describeCredential(module: CredentialTypeModule): PluginCredentialTypeWire {
  return {
    name: module.name,
    displayName: module.displayName,
    ...(module.description !== undefined ? { description: module.description } : {}),
    ...(module.icon !== undefined ? { icon: module.icon } : {}),
    ...(module.documentationUrl !== undefined ? { documentationUrl: module.documentationUrl } : {}),
    properties: structuredClone(module.properties) as unknown as Record<string, unknown>[],
    ...(module.extends ? { extends: [...module.extends] } : {}),
    ...(module.oauth2 ? { oauth2: { ...module.oauth2 } } : {}),
    authenticate: typeof module.authenticate === "function",
    ...(module.test ? { test: typeof module.test === "function" ? "function" as const : { request: structuredClone(module.test.request) as unknown as Record<string, unknown> } } : {}),
  };
}

rpc.handle("load", async (params): Promise<LoadAnswer> => {
  const { generation, dirs } = params as { generation: number; dirs: string[] };
  const registry = new NodeTypeRegistry();
  const plugins: LoadAnswer["plugins"] = [];
  for (const dir of dirs) {
    const loaded = await loadWorkflowPlugin(dir, registry);
    plugins.push({
      name: loaded.name,
      version: loaded.version,
      dir: loaded.dir,
      ...(loaded.namespace ? { namespace: loaded.namespace } : {}),
      errors: loaded.errors,
      nodeTypes: loaded.nodeTypes.map((type) => describeNodeType(nodeTypeIn(registry, type))),
      credentialTypes: loaded.credentialTypes.flatMap((type) => {
        const module = registry.credentialModule(type);
        return module ? [describeCredential(module)] : [];
      }),
    });
  }
  generations.set(generation, registry);
  return { plugins, registryErrors: registry.errors };
});

function nodeTypeIn(registry: NodeTypeRegistry, type: string): NodeType {
  const definition = registry.get(type)?.definition;
  if (!definition) throw new Error(`${type} was not registered`);
  return definition;
}

rpc.handleSync("ping", () => true);

rpc.handleSync("ports", (params) => {
  const { direction, values, ...ref } = params as TypeRef & { direction: "inputs" | "outputs" | "outputNames"; values: Params };
  const ports = nodeType(ref)[direction];
  return typeof ports === "function" ? ports(values) : ports;
});

rpc.handleSync("migrate", (params) => {
  const { values, fromVersion, ...ref } = params as TypeRef & { values: Params; fromVersion: number };
  const migrate = nodeType(ref).migrate;
  return migrate ? migrate(values, fromVersion) : values;
});

rpc.handleSync("webhookInfo", (params) => {
  const { what, node, values, ...ref } = params as TypeRef & { what: "methods" | "path" | "responseMode"; node: WorkflowNode; values: Params };
  const webhook = nodeType(ref).webhook;
  if (!webhook) throw new WorkflowError("invalid_parameter", `"${ref.type}" has no webhook`);
  return what === "path" ? webhook.path(node, values) : webhook[what](values);
});

rpc.handle("execute", async (params, meta) => {
  const { mode, scope, snapshot, ...ref } = params as TypeRef & { mode: "execute" | "dryRun"; scope: number; snapshot: ExecuteSnapshot };
  const run = nodeType(ref)[mode];
  if (!run) throw new WorkflowError("invalid_parameter", `"${ref.type}" cannot be executed`);
  const { ctx, state } = childExecuteContext(rpc, scope, snapshot, meta.signal);
  try {
    const outputs = await run.call(nodeType(ref), ctx);
    return { outputs, ...state() };
  } catch (error) {
    if (error instanceof ChildWait) return { wait: error.request, ...state() };
    throw error;
  }
});

rpc.handle("manualTrigger", async (params) => {
  const { scope, snapshot, ...ref } = params as TypeRef & { scope: number; snapshot: TriggerSnapshot };
  const manual = nodeType(ref).trigger?.manualTrigger;
  if (!manual) throw new WorkflowError("invalid_parameter", `"${ref.type}" has no manual start`);
  return manual(childManualContext(rpc, scope, snapshot));
});

rpc.handle("activate", async (params) => {
  const { scope, snapshot, ...ref } = params as TypeRef & { scope: number; snapshot: TriggerSnapshot };
  const activate = nodeType(ref).trigger?.activate;
  if (!activate) throw new WorkflowError("invalid_parameter", `"${ref.type}" cannot be activated`);
  const abort = new AbortController();
  aborts.set(scope, abort);
  const { ctx, saveStatic } = childTriggerContext(rpc, scope, snapshot, abort.signal, callbacks);
  let handle: Awaited<ReturnType<typeof activate>>;
  try {
    handle = await activate(ctx);
  } catch (error) {
    aborts.delete(scope);
    throw error;
  }
  const id = nextHandle++;
  triggers.set(id, {
    deactivate: async () => {
      abort.abort();
      aborts.delete(scope);
      try {
        await handle.deactivate();
      } finally {
        saveStatic();
      }
    },
    ...(handle.nextRunAt ? { nextRunAt: () => handle.nextRunAt?.() } : {}),
  });
  return { handle: id, nextRunAt: typeof handle.nextRunAt === "function" };
});

rpc.handle("deactivate", async (params) => {
  const id = (params as { handle: number }).handle;
  const trigger = triggers.get(id);
  triggers.delete(id);
  await trigger?.deactivate();
});

rpc.handleSync("nextRunAt", (params) => triggers.get((params as { handle: number }).handle)?.nextRunAt?.());

rpc.onNotify("trigger.abort", (params) => aborts.get((params as { scope: number }).scope)?.abort());

rpc.onNotify("trigger.fire", (params) => callbacks.get((params as { callback: number }).callback)?.());

rpc.handle("webhookHandle", async (params) => {
  const { scope, snapshot, request, ...ref } = params as TypeRef & { scope: number; snapshot: Pick<TriggerSnapshot, "node" | "workflow">; request: WebhookRequestData };
  const webhook = nodeType(ref).webhook;
  if (!webhook) throw new WorkflowError("invalid_parameter", `"${ref.type}" has no webhook`);
  return webhook.handle(childWebhookContext(rpc, scope, snapshot), { ...request, rawBody: Buffer.from(request.rawBody) });
});

rpc.handle("credAuthenticate", async (params) => {
  const { data, request, ...ref } = params as TypeRef & { data: Record<string, unknown>; request: Parameters<NonNullable<CredentialTypeModule["authenticate"]>>[1] };
  const authenticate = credentialModule(ref).authenticate;
  return authenticate ? authenticate(data, request) : request;
});

rpc.handle("credTest", async (params) => {
  const { data, scope, ...ref } = params as TypeRef & { data: Record<string, unknown>; scope: number };
  const test = credentialModule(ref).test;
  if (typeof test !== "function") throw new WorkflowError("invalid_parameter", `"${ref.type}" has no test function`);
  return test(data, { httpRequest: (options) => rpc.request("ctx.http", { scope, options }) });
});
