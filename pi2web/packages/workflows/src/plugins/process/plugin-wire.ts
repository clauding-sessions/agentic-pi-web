// What the plugin process says about its plugins (T9.5/3): node and credential
// types as data, with flags for the functions that stay in the plugin process.
// The server checks every answer with these schemas before it registers a
// type or uses a result.
import { z } from "zod";

/** Ports or labels a function computes from the parameters: asked for in the plugin process. */
export const DYNAMIC = "dynamic";

const Port = z.object({ type: z.string(), displayName: z.string().optional(), maxConnections: z.number().optional(), required: z.boolean().optional() });
const Ports = z.union([z.array(Port), z.literal(DYNAMIC)]);
const Record = z.record(z.string(), z.unknown());

export const PluginNodeTypeWire = z.object({
  name: z.string(),
  displayName: z.string(),
  description: z.string(),
  icon: z.string(),
  group: z.array(z.string()),
  aliases: z.array(z.string()).optional(),
  versions: z.array(z.number()),
  defaultVersion: z.number(),
  inputs: Ports,
  outputs: Ports,
  outputNames: z.union([z.array(z.string()), z.literal(DYNAMIC)]).optional(),
  properties: z.array(Record),
  credentials: z.array(Record).optional(),
  sideEffects: z.boolean().optional(),
  publicInput: z.boolean().optional(),
  execute: z.boolean(),
  dryRun: z.boolean(),
  migrate: z.boolean(),
  trigger: z.object({ activate: z.boolean(), manualTrigger: z.boolean(), manualOnly: z.boolean().optional(), invokedOnly: z.boolean().optional() }).optional(),
  webhook: z.boolean(),
});
export type PluginNodeTypeWire = z.infer<typeof PluginNodeTypeWire>;

export const PluginCredentialTypeWire = z.object({
  name: z.string(),
  displayName: z.string(),
  description: z.string().optional(),
  icon: z.string().optional(),
  documentationUrl: z.string().optional(),
  properties: z.array(Record),
  extends: z.array(z.enum(["oauth2", "headerAuth", "basicAuth"])).optional(),
  oauth2: Record.optional(),
  authenticate: z.boolean(),
  /** A request the server sends itself, or a function in the plugin process. */
  test: z.union([z.object({ request: Record }), z.literal("function")]).optional(),
});
export type PluginCredentialTypeWire = z.infer<typeof PluginCredentialTypeWire>;

export const LoadedPluginWire = z.object({
  name: z.string(),
  version: z.string(),
  dir: z.string(),
  namespace: z.string().optional(),
  errors: z.array(z.string()),
  nodeTypes: z.array(PluginNodeTypeWire),
  credentialTypes: z.array(PluginCredentialTypeWire),
});
export type LoadedPluginWire = z.infer<typeof LoadedPluginWire>;

export const LoadAnswer = z.object({
  plugins: z.array(LoadedPluginWire),
  registryErrors: z.array(z.object({ source: z.string(), message: z.string() })),
});
export type LoadAnswer = z.infer<typeof LoadAnswer>;

const Item = z.object({ json: Record }).loose();
/** execute()/dryRun(): the outputs, or the wait the node asked for; the state it changed comes back too. */
export const ExecuteAnswer = z.object({
  outputs: z.array(z.array(Item).nullable()).optional(),
  wait: Record.optional(),
  staticData: z.record(z.string(), Record).optional(),
  nodeContext: Record.optional(),
});
export const ItemsAnswer = z.array(Item);
export const ActivateAnswer = z.object({ handle: z.number(), nextRunAt: z.boolean() });
export const WebhookAnswer = Record;
export const CredentialTestAnswer = z.object({ ok: z.boolean(), message: z.string().optional() });

/** The server's methods the plugin process calls back, per context (child-contexts.ts, server-scopes.ts). */
export const CALLBACK = {
  param: "ctx.param",
  evaluate: "ctx.evaluate",
  subNodes: "ctx.subNodes",
  subParam: "ctx.subParam",
  staticData: "ctx.staticData",
  nodeContext: "ctx.nodeContext",
  nodeOutputs: "ctx.nodeOutputs",
  webhookResponse: "ctx.webhookResponse",
  cwdAllowed: "ctx.cwdAllowed",
  credentials: "ctx.credentials",
  executeWorkflow: "ctx.executeWorkflow",
  prepareBinary: "ctx.prepareBinary",
  binary: "ctx.binary",
  http: "ctx.http",
  report: "ctx.report",
  /** `getNodeParameter(name, fallback)` of a trigger, a manual start or a webhook. */
  nodeParam: "ctx.nodeParam",
  triggerState: "trigger.state",
  triggerSetState: "trigger.setState",
  triggerStaticData: "trigger.staticData",
  triggerSaveStatic: "trigger.saveStatic",
  triggerRunning: "trigger.isRunning",
  triggerEmit: "trigger.emit",
  triggerPathAllowed: "trigger.pathAllowed",
  triggerSchedule: "trigger.schedule",
} as const;

/** What a running node reports without waiting for an answer. */
export type Report =
  | { kind: "progress"; event: unknown }
  | { kind: "cost"; usage: unknown }
  | { kind: "itemError"; itemIndex: number; error: unknown }
  | { kind: "hint"; message: string; type?: "info" | "warning" }
  | { kind: "console"; lines: string[] }
  | { kind: "log"; level: "debug" | "info" | "warn" | "error"; message: string; meta?: object };
