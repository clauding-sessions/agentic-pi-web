// The contexts a plugin's code sees in the plugin process (T9.5/3): the same
// ExecuteContext, TriggerContext and WebhookContext as in the server, built
// from what the server sent with the call and from calls back to it. Reads the
// code expects at once (parameters, expressions, state) are synchronous calls;
// reports go without an answer. The static data and node context the code
// changes are copies the server takes over when the call ends.
import { isRecord } from "@pi2web/shared/is-record";
import type { ExecuteContext, ResumeData, SubNodeHandle, WaitRequest } from "../../node-types.ts";
import type { NodeLogger } from "../../node-helper-types.ts";
import type { TriggerContext, WebhookContext } from "../../trigger-node-types.ts";
import type { ConnectionType, Item, WorkflowNode, WorkflowSettings } from "../../types.ts";
import { CALLBACK, type Report } from "./plugin-wire.ts";
import type { RpcEndpoint } from "./rpc-endpoint.ts";

/** How long a synchronous call back may take: the server answers between its other work. */
const CALLBACK_MS = 60_000;

/** Thrown by `putExecutionToWait()`; the call answers with the wait. */
export class ChildWait extends Error {
  readonly request: WaitRequest;
  constructor(request: WaitRequest) {
    super("The execution waits");
    this.name = "ChildWait";
    this.request = request;
  }
}

export interface ExecuteSnapshot {
  node: WorkflowNode;
  workflow: ExecuteContext["workflow"];
  execution: ExecuteContext["execution"];
  runIndex: number;
  inputs: (Item[] | null)[];
  resumeData?: ResumeData;
  reachedByPublicInput?: boolean;
}

export interface TriggerSnapshot {
  node: WorkflowNode;
  workflow: TriggerContext["workflow"];
  settings: WorkflowSettings;
}

let nextCallback = 1;
const sync = (rpc: RpcEndpoint, method: string, params: object) => rpc.requestSync(method, params, CALLBACK_MS);
const withFallback = <T>(value: unknown, fallback: T | undefined): T => (value === undefined ? fallback : value) as T;

function logger(rpc: RpcEndpoint, scope: number): NodeLogger {
  const log = (level: "debug" | "info" | "warn" | "error") => (message: string, meta?: object) => {
    const report: Report = { kind: "log", level, message: String(message), ...(meta ? { meta } : {}) };
    rpc.notify(CALLBACK.report, { scope, report });
  };
  return { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") };
}

export function childExecuteContext(rpc: RpcEndpoint, scope: number, snapshot: ExecuteSnapshot, signal: AbortSignal) {
  const report = (value: Report) => rpc.notify(CALLBACK.report, { scope, report: value });
  const staticData = new Map<string, Record<string, unknown>>();
  let nodeContext: Record<string, unknown> | undefined;
  const ctx: ExecuteContext = {
    node: snapshot.node,
    workflow: snapshot.workflow,
    execution: snapshot.execution,
    runIndex: snapshot.runIndex,
    signal,
    ...(snapshot.reachedByPublicInput !== undefined ? { reachedByPublicInput: snapshot.reachedByPublicInput } : {}),
    getInputData: (inputIndex = 0) => snapshot.inputs[inputIndex] ?? [],
    getInputCount: () => snapshot.inputs.filter((items) => items !== null).length,
    getNodeParameter: <T>(name: string, itemIndex: number, fallback?: T) => withFallback<T>(sync(rpc, CALLBACK.param, { scope, name, itemIndex }), fallback),
    evaluateExpression: (expression, itemIndex) => sync(rpc, CALLBACK.evaluate, { scope, expression, itemIndex }),
    assertCwdAllowed: async (cwd) => {
      await rpc.request(CALLBACK.cwdAllowed, { scope, cwd });
    },
    getCredentials: async <T>(name: string) => (await rpc.request(CALLBACK.credentials, { scope, name })) as T,
    getSubNodes: (type: ConnectionType): SubNodeHandle[] => {
      const nodes = sync(rpc, CALLBACK.subNodes, { scope, type }) as WorkflowNode[];
      return nodes.map((node, index) => ({
        node,
        getParameter: <T>(name: string, itemIndex: number, fallback?: T) => withFallback<T>(sync(rpc, CALLBACK.subParam, { scope, type, index, name, itemIndex }), fallback),
      }));
    },
    getStaticData: (which) => {
      let data = staticData.get(which);
      if (!data) {
        const fetched = sync(rpc, CALLBACK.staticData, { scope, which });
        data = isRecord(fetched) ? fetched : {};
        staticData.set(which, data);
      }
      return data;
    },
    sendProgress: (event) => report({ kind: "progress", event }),
    addCost: (usage) => report({ kind: "cost", usage }),
    reportItemError: (itemIndex, error) => report({ kind: "itemError", itemIndex, error }),
    addHint: (message, type) => report({ kind: "hint", message: String(message), ...(type ? { type } : {}) }),
    sendWebhookResponse: (response) => sync(rpc, CALLBACK.webhookResponse, { scope, response }) === true,
    putExecutionToWait: (request) => {
      throw new ChildWait(request);
    },
    getResumeData: () => snapshot.resumeData,
    getNodeContext: () => {
      if (!nodeContext) {
        const fetched = sync(rpc, CALLBACK.nodeContext, { scope });
        nodeContext = isRecord(fetched) ? fetched : {};
      }
      return nodeContext;
    },
    getNodeOutputs: () => sync(rpc, CALLBACK.nodeOutputs, { scope }) as Record<string, Item[]>,
    addConsoleOutput: (lines) => report({ kind: "console", lines: lines.map(String) }),
    executeWorkflow: async (request) => (await rpc.request(CALLBACK.executeWorkflow, { scope, request })) as Awaited<ReturnType<ExecuteContext["executeWorkflow"]>>,
    helpers: {
      prepareBinaryData: async (data, fileName, mimeType) => (await rpc.request(CALLBACK.prepareBinary, { scope, data, fileName, mimeType })) as Awaited<ReturnType<ExecuteContext["helpers"]["prepareBinaryData"]>>,
      getBinaryDataBuffer: async (itemIndex, property, inputIndex) => Buffer.from((await rpc.request(CALLBACK.binary, { scope, itemIndex, property, inputIndex })) as Uint8Array),
      returnJsonArray: (data) => data.map((value) => (isRecord(value) ? { json: value } : { json: { value } })),
      constructExecutionMetaData: (items, { itemData }) => items.map((item) => ({ ...item, pairedItem: itemData })),
      httpRequest: (options) => rpc.request(CALLBACK.http, { scope, options }),
    },
    logger: logger(rpc, scope),
  };
  /** What the code changed, for the server to take over. */
  const state = () => ({
    ...(staticData.size ? { staticData: Object.fromEntries(staticData) } : {}),
    ...(nodeContext ? { nodeContext } : {}),
  });
  return { ctx, state };
}

export function childTriggerContext(rpc: RpcEndpoint, scope: number, snapshot: TriggerSnapshot, signal: AbortSignal, callbacks: Map<number, () => void>) {
  let staticData: Record<string, unknown> | undefined;
  const saveStatic = () => {
    if (staticData) rpc.notify(CALLBACK.triggerSaveStatic, { scope, data: staticData });
  };
  const ctx: TriggerContext = {
    node: snapshot.node,
    workflow: snapshot.workflow,
    settings: snapshot.settings,
    getNodeParameter: <T>(name: string, fallback?: T) => withFallback<T>(sync(rpc, CALLBACK.nodeParam, { scope, name }), fallback),
    emit: async (items, options) => {
      saveStatic();
      return (await rpc.request(CALLBACK.triggerEmit, { scope, items, ...(options ? { options } : {}) })) as string | undefined;
    },
    getState: () => sync(rpc, CALLBACK.triggerState, { scope }) as ReturnType<TriggerContext["getState"]>,
    setState: (patch) => {
      saveStatic();
      sync(rpc, CALLBACK.triggerSetState, { scope, patch });
    },
    getStaticData: () => {
      if (!staticData) {
        const fetched = sync(rpc, CALLBACK.triggerStaticData, { scope });
        staticData = isRecord(fetched) ? fetched : {};
      }
      return staticData;
    },
    schedule: (at, callback) => {
      const id = nextCallback++;
      callbacks.set(id, () => {
        callbacks.delete(id);
        callback();
      });
      rpc.notify(CALLBACK.triggerSchedule, { scope, at: at.toISOString(), callback: id });
    },
    isWorkflowRunning: () => sync(rpc, CALLBACK.triggerRunning, { scope }) === true,
    assertPathAllowed: async (path) => {
      await rpc.request(CALLBACK.triggerPathAllowed, { scope, path });
    },
    getCredentials: async <T>(name: string) => (await rpc.request(CALLBACK.credentials, { scope, name })) as T,
    signal,
    helpers: { httpRequest: (options) => rpc.request(CALLBACK.http, { scope, options }) },
    logger: logger(rpc, scope),
  };
  return { ctx, saveStatic };
}

/** A manual start's context: node, workflow, parameters and the logger. */
export function childManualContext(rpc: RpcEndpoint, scope: number, snapshot: Pick<TriggerSnapshot, "node" | "workflow">) {
  return {
    node: snapshot.node,
    workflow: snapshot.workflow,
    getNodeParameter: <T>(name: string, fallback?: T) => withFallback<T>(sync(rpc, CALLBACK.nodeParam, { scope, name }), fallback),
    logger: logger(rpc, scope),
  };
}

export function childWebhookContext(rpc: RpcEndpoint, scope: number, snapshot: Pick<WebhookContext, "node" | "workflow">): WebhookContext {
  return {
    node: snapshot.node,
    workflow: snapshot.workflow,
    getNodeParameter: <T>(name: string, fallback?: T) => withFallback<T>(sync(rpc, CALLBACK.nodeParam, { scope, name }), fallback),
    getCredentials: async (name) => (await rpc.request(CALLBACK.credentials, { scope, name })) as Record<string, unknown>,
  };
}
