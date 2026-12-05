// The SDK's test harness (11 §7): runNode() and runTrigger() with a fake context. Expressions
// ("={{ … }}") are evaluated with plain JavaScript and `$json`, `$itemIndex`, `$input`, `$vars`:
// enough for a plugin's tests. Pi Web evaluates them in its sandbox (03), with every variable.

import type { BinaryRef, Item, ParameterValue, Params, WorkflowNode } from "./types.ts";
import type { ExecuteContext, NodeProperty, NodeType, ResumeData, WaitRequest } from "./node-types.ts";
import type { TriggerContext } from "./trigger-node-types.ts";
import type { HttpRequestOptions } from "./node-helper-types.ts";

export interface RunNodeOptions {
  parameters?: Params;
  /** Main input items (input 0), or several inputs. */
  items?: Item[] | Item[][];
  /** Credential data by credential type name. */
  credentials?: Record<string, Record<string, unknown>>;
  vars?: Record<string, string>;
  resumeData?: ResumeData;
  staticData?: Record<string, unknown>;
  signal?: AbortSignal;
  /**
   * Answers `ctx.helpers.httpRequest` (a fake service). Without it, requests without a credential
   * go out with fetch; requests with one fail, since only Pi Web applies credentials.
   */
  httpRequest?: (options: HttpRequestOptions) => Promise<unknown>;
}

/** The harness's `helpers.httpRequest`: the given fake, or plain fetch for requests without a credential. */
function harnessHttp(fake: RunNodeOptions["httpRequest"], declared: readonly string[], signal?: AbortSignal) {
  return async (options: HttpRequestOptions): Promise<unknown> => {
    if (options.credential && !declared.includes(options.credential)) throw new Error(`the node does not declare the ${options.credential} credential`);
    if (fake) return fake(options);
    if (options.credential) throw new Error("pass httpRequest to runNode()/runTrigger() to answer requests with a credential");
    const url = new URL(options.url);
    for (const [key, value] of Object.entries(options.qs ?? {})) for (const entry of Array.isArray(value) ? value : [value]) url.searchParams.append(key, String(entry));
    const json = options.body !== undefined && typeof options.body === "object" && !Buffer.isBuffer(options.body);
    const response = await fetch(url, {
      method: options.method ?? "GET",
      headers: { ...(json ? { "Content-Type": "application/json" } : {}), ...(options.headers ?? {}) },
      ...(options.body !== undefined ? { body: json ? JSON.stringify(options.body) : (options.body as string) } : {}),
      ...(signal ? { signal } : {}),
    });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // text
    }
    if (response.status >= 400 && !options.ignoreHttpStatusErrors) throw new Error(`${response.status} ${response.statusText}`);
    return options.returnFullResponse ? { statusCode: response.status, statusMessage: response.statusText, headers: Object.fromEntries(response.headers), body } : body;
  };
}

export interface RunNodeResult {
  output: Item[][];
  hints: { type: string; message: string }[];
  console: string[];
  progress: unknown[];
  /** Set when the node asked to wait (`ctx.putExecutionToWait`). */
  wait?: WaitRequest;
}

export interface RunTriggerResult {
  emitted: { items: Item[]; dedupeKey?: string }[];
  deactivate(): Promise<void>;
  /** Fires the callbacks the trigger scheduled, in time order. */
  fireScheduled(): void;
}

class WaitSignal extends Error {
  readonly request: WaitRequest;
  constructor(request: WaitRequest) {
    super("wait");
    this.request = request;
  }
}

function defaults(properties: readonly NodeProperty[]): Params {
  const result: Params = {};
  for (const property of properties) if (property.default !== undefined) result[property.name] = property.default;
  return result;
}

function byPath(source: unknown, path: string): unknown {
  if (source && typeof source === "object" && path in (source as Record<string, unknown>)) return (source as Record<string, unknown>)[path];
  return path.split(".").reduce<unknown>((current, key) => (current && typeof current === "object" ? (current as Record<string, unknown>)[key] : undefined), source);
}

function evaluate(value: ParameterValue | undefined, scope: Record<string, unknown>): unknown {
  if (typeof value === "string" && value.startsWith("=")) {
    const template = value.slice(1);
    const run = (code: string) => new Function(...Object.keys(scope), `return (${code});`)(...Object.values(scope)) as unknown;
    const whole = /^\{\{([\s\S]*)\}\}$/.exec(template.trim());
    if (whole) return run(whole[1] ?? "");
    return template.replace(/\{\{([\s\S]*?)\}\}/g, (_, code: string) => {
      const result = run(code);
      return result === null || result === undefined ? "" : typeof result === "object" ? JSON.stringify(result) : String(result);
    });
  }
  if (Array.isArray(value)) return value.map((entry) => evaluate(entry, scope));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, evaluate(entry, scope)]));
  return value;
}

function testNode(node: NodeType, parameters: Params): WorkflowNode {
  return { id: "test", name: node.displayName, type: `plugin.${node.name}`, typeVersion: node.defaultVersion, position: [0, 0], parameters };
}

export async function runNode(node: NodeType, options: RunNodeOptions = {}): Promise<RunNodeResult> {
  if (!node.execute) throw new Error(`${node.name} has no execute()`);
  const parameters = { ...defaults(node.properties), ...(options.parameters ?? {}) };
  const inputs: Item[][] = !options.items ? [[{ json: {} }]] : Array.isArray(options.items[0]) ? options.items as Item[][] : [options.items as Item[]];
  const hints: RunNodeResult["hints"] = [];
  const consoleLines: string[] = [];
  const progress: unknown[] = [];
  const nodeContext: Record<string, unknown> = {};
  const staticData = options.staticData ?? {};
  const signal = options.signal ?? new AbortController().signal;
  const scopeFor = (itemIndex: number) => ({
    $json: inputs[0]?.[itemIndex]?.json ?? {},
    $itemIndex: itemIndex,
    $input: { all: () => inputs[0] ?? [], first: () => inputs[0]?.[0], last: () => inputs[0]?.[inputs[0].length - 1], item: inputs[0]?.[itemIndex] },
    $vars: options.vars ?? {},
  });
  const ctx: ExecuteContext = {
    node: testNode(node, parameters),
    workflow: { id: "test-workflow", name: "Test", active: false, timezone: "UTC" },
    execution: { id: "test-execution", mode: "manual", customData: {} },
    runIndex: 0,
    signal,
    getInputData: (inputIndex = 0) => inputs[inputIndex] ?? [],
    getInputCount: () => inputs.filter((items) => items !== null).length,
    getNodeParameter: <T>(name: string, itemIndex: number, fallback?: T) => {
      const raw = name in parameters ? parameters[name] : byPath(parameters, name) as ParameterValue | undefined;
      const value = raw === undefined ? undefined : evaluate(raw, scopeFor(itemIndex));
      return (value === undefined ? fallback : value) as T;
    },
    evaluateExpression: (expression, itemIndex) => evaluate(expression, scopeFor(itemIndex)),
    assertCwdAllowed: async () => {},
    getCredentials: async <T>(name: string) => {
      const data = options.credentials?.[name];
      if (!data) throw new Error(`No ${name} credential given to runNode()`);
      if (!(node.credentials ?? []).some((credential) => credential.name === name)) throw new Error(`${node.name} does not declare the ${name} credential`);
      return data as T;
    },
    getSubNodes: () => [],
    getStaticData: () => staticData,
    sendProgress: (event) => progress.push(event),
    addCost: () => {},
    reportItemError: (itemIndex, error) => hints.push({ type: "error", message: `Item ${itemIndex}: ${error.message}` }),
    addHint: (message, type = "info") => hints.push({ type, message }),
    sendWebhookResponse: () => false,
    executeWorkflow: async () => {
      throw new Error("executeWorkflow is not available in the test harness");
    },
    putExecutionToWait: (request) => {
      throw new WaitSignal(request);
    },
    getResumeData: () => options.resumeData,
    getNodeContext: () => nodeContext,
    getNodeOutputs: () => ({}),
    addConsoleOutput: (lines) => consoleLines.push(...lines),
    helpers: {
      prepareBinaryData: async (data: Buffer, fileName?: string, mimeType?: string): Promise<BinaryRef> => ({
        id: `test-${Math.random().toString(36).slice(2)}`,
        ...(fileName ? { fileName } : {}),
        mimeType: mimeType ?? "application/octet-stream",
        fileSize: data.length,
        data: data.toString("base64"),
      }),
      getBinaryDataBuffer: async (itemIndex, property, inputIndex = 0) => {
        const ref = inputs[inputIndex]?.[itemIndex]?.binary?.[property];
        if (!ref?.data) throw new Error(`Item ${itemIndex} has no inline binary "${property}"`);
        return Buffer.from(ref.data, "base64");
      },
      returnJsonArray: (data) => data.map((value) => (value && typeof value === "object" && !Array.isArray(value) ? { json: value as Record<string, unknown> } : { json: { value } })),
      constructExecutionMetaData: (items, { itemData }) => items.map((item) => ({ ...item, pairedItem: itemData })),
      httpRequest: harnessHttp(options.httpRequest, (node.credentials ?? []).map((credential) => credential.name), options.signal),
    },
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  };
  try {
    const output = await node.execute(ctx);
    return { output, hints, console: consoleLines, progress };
  } catch (error) {
    if (error instanceof WaitSignal) return { output: [], hints, console: consoleLines, progress, wait: error.request };
    throw error;
  }
}

export async function runTrigger(node: NodeType, options: { parameters?: Params; credentials?: Record<string, Record<string, unknown>>; httpRequest?: RunNodeOptions["httpRequest"] } = {}): Promise<RunTriggerResult> {
  if (!node.trigger?.activate) throw new Error(`${node.name} has no trigger.activate()`);
  const parameters = { ...defaults(node.properties), ...(options.parameters ?? {}) };
  const emitted: RunTriggerResult["emitted"] = [];
  const scheduled: { at: Date; callback: () => void }[] = [];
  let state = {};
  const controller = new AbortController();
  const declared = (node.credentials ?? []).map((credential) => credential.name);
  const ctx: TriggerContext = {
    node: testNode(node, parameters),
    workflow: { id: "test-workflow", name: "Test", active: true, timezone: "UTC" },
    settings: {},
    getNodeParameter: <T>(name: string, fallback?: T) => ((name in parameters ? parameters[name] : byPath(parameters, name)) ?? fallback) as T,
    emit: async (items, emitOptions) => {
      emitted.push({ items, ...(emitOptions?.dedupeKey ? { dedupeKey: emitOptions.dedupeKey } : {}) });
      return `test-${emitted.length}`;
    },
    getState: () => state,
    setState: (patch) => {
      state = { ...state, ...patch };
    },
    getStaticData: () => ({}),
    schedule: (at, callback) => scheduled.push({ at, callback }),
    isWorkflowRunning: () => false,
    assertPathAllowed: async () => {},
    getCredentials: async <T>(name: string) => {
      const data = options.credentials?.[name];
      if (!data) throw new Error(`No ${name} credential given to runTrigger()`);
      if (!declared.includes(name)) throw new Error(`${node.name} does not declare the ${name} credential`);
      return data as T;
    },
    signal: controller.signal,
    helpers: { httpRequest: harnessHttp(options.httpRequest, declared, controller.signal) },
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  };
  const handle = await node.trigger.activate(ctx);
  return {
    emitted,
    deactivate: async () => {
      controller.abort();
      await handle.deactivate();
    },
    fireScheduled: () => {
      for (const entry of scheduled.splice(0).sort((left, right) => left.at.getTime() - right.at.getTime())) entry.callback();
    },
  };
}
