// The Code node's JavaScript runner (04 §3): a pool of worker threads with memory
// limits; each task runs the author's code in a `vm` context inside the worker. A timeout or a
// heap overflow terminates the worker and a fresh one replaces it. The worker source is a string
// (not a file next to this module), so no bundler has to know about a worker entry.

import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { WorkflowError } from "../errors.ts";

export interface CodeTask {
  code: string;
  mode: "runOnceForAllItems" | "runOnceForEachItem";
  items: { json: unknown; binary?: unknown }[];
  /** Read-only data for $(), $vars, $workflow, $execution … */
  context: Record<string, unknown>;
  /** Modules `require()` may load (P2W_WORKFLOW_JS_ALLOW). */
  allowModules: string[];
  modulesDir?: string;
}

export interface CodeResult {
  result: unknown;
  console: string[];
}

const WORKER_SOURCE = String.raw`
const { parentPort } = require("worker_threads");
const vm = require("vm");
const { createRequire } = require("module");
const path = require("path");
let luxon;
try { luxon = require("luxon"); } catch { luxon = undefined; }
let jmespath;
try { jmespath = require("jmespath"); } catch { jmespath = undefined; }

function format(value) {
  if (typeof value === "string") return value;
  try { return JSON.stringify(value); } catch { return String(value); }
}

function nodeAccessor(outputs, name, itemIndex) {
  const items = outputs[name];
  if (!items) throw new Error("Node '" + name + "' has not run (or did not output data)");
  return {
    all: () => items,
    first: () => items[0],
    last: () => items[items.length - 1],
    get item() { return items[Math.min(itemIndex, items.length - 1)]; },
    isExecuted: true,
  };
}

parentPort.on("message", async (task) => {
  const lines = [];
  const log = (...args) => { if (lines.length < 200) lines.push(args.map(format).join(" ").slice(0, 2048)); };
  const allowed = new Set(task.allowModules);
  const baseRequire = createRequire(path.join(task.modulesDir || process.cwd(), "index.js"));
  const guardedRequire = (name) => {
    if (!allowed.has(name)) throw new Error("Module '" + name + "' is not allowed (P2W_WORKFLOW_JS_ALLOW)");
    return baseRequire(name);
  };
  const ctx = task.context;
  const run = async (scope, itemIndex) => {
    const sandbox = Object.assign(Object.create(null), {
      console: { log, info: log, warn: log, error: log, debug: log },
      require: guardedRequire,
      $: (name) => nodeAccessor(ctx.outputs, name, itemIndex),
      $node: new Proxy({}, { get: (_target, name) => ({ json: nodeAccessor(ctx.outputs, String(name), itemIndex).item?.json }) }),
      $vars: ctx.vars, $env: ctx.env, $workflow: ctx.workflow, $execution: ctx.execution,
      $prevNode: ctx.prevNode, $runIndex: ctx.runIndex,
      $now: luxon ? luxon.DateTime.now().setZone(ctx.timezone) : new Date(),
      $today: luxon ? luxon.DateTime.now().setZone(ctx.timezone).startOf("day") : new Date(new Date().toDateString()),
      $jmespath: (data, expression) => {
        if (!jmespath) throw new Error("$jmespath is not available");
        return jmespath.search(data, String(expression));
      },
      DateTime: luxon && luxon.DateTime, Duration: luxon && luxon.Duration, Interval: luxon && luxon.Interval,
      setTimeout, clearTimeout, URL, URLSearchParams, TextEncoder, TextDecoder, structuredClone,
      ...scope,
    });
    const context = vm.createContext(sandbox, { codeGeneration: { strings: true, wasm: false } });
    const script = new vm.Script("(async () => {\n" + task.code + "\n})()", { filename: "Code", lineOffset: -1 });
    return await script.runInContext(context);
  };
  try {
    // Syntax errors first, with their position.
    new vm.Script("(async () => {\n" + task.code + "\n})()", { filename: "Code", lineOffset: -1 });
  } catch (error) {
    parentPort.postMessage({ error: { code: "code_syntax_error", message: String(error && error.message || error), stack: String(error && error.stack || "") }, console: lines });
    return;
  }
  try {
    let result;
    if (task.mode === "runOnceForEachItem") {
      result = [];
      for (let index = 0; index < task.items.length; index += 1) {
        const item = task.items[index];
        const input = { item, all: () => task.items, first: () => task.items[0], last: () => task.items[task.items.length - 1] };
        const value = await run({ $input: input, $json: item.json, $binary: item.binary || {}, $itemIndex: index, item }, index);
        result.push(value === undefined ? null : value);
      }
    } else {
      const input = { all: () => task.items, first: () => task.items[0], last: () => task.items[task.items.length - 1], item: task.items[0] };
      result = await run({ $input: input, items: task.items, $json: task.items[0] ? task.items[0].json : {}, $itemIndex: 0 }, 0);
    }
    parentPort.postMessage({ result: JSON.parse(JSON.stringify(result === undefined ? null : result)), console: lines });
  } catch (error) {
    const stack = String(error && error.stack || "");
    const line = /Code:(\d+)/.exec(stack);
    parentPort.postMessage({ error: { code: "code_runtime_error", message: String(error && error.message || error) + (line ? " [line " + line[1] + "]" : ""), stack }, console: lines });
  }
});
`;

interface PoolWorker {
  worker: Worker;
  busy: boolean;
}

const POOL_KEY = Symbol.for("pi-web.workflowJsPool");

class JsPool {
  private readonly workers: PoolWorker[] = [];
  private readonly waiters: ((worker: PoolWorker) => void)[] = [];
  private readonly size = Math.min(4, Math.max(1, availableParallelism()));

  private spawn(): PoolWorker {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 64, stackSizeMb: 4 },
      env: {},
    });
    worker.unref();
    const entry: PoolWorker = { worker, busy: false };
    worker.on("error", () => this.replace(entry));
    worker.on("exit", () => this.replace(entry));
    this.workers.push(entry);
    return entry;
  }

  private replace(entry: PoolWorker): void {
    const index = this.workers.indexOf(entry);
    if (index !== -1) this.workers.splice(index, 1);
  }

  private acquire(): Promise<PoolWorker> {
    const idle = this.workers.find((entry) => !entry.busy);
    if (idle) {
      idle.busy = true;
      return Promise.resolve(idle);
    }
    if (this.workers.length < this.size) {
      const entry = this.spawn();
      entry.busy = true;
      return Promise.resolve(entry);
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  private release(entry: PoolWorker): void {
    entry.busy = false;
    const next = this.waiters.shift();
    if (!next) return;
    // A terminated worker left the pool: the waiter gets a new one.
    const worker = this.workers.includes(entry) ? entry : this.spawn();
    worker.busy = true;
    next(worker);
  }

  async run(task: CodeTask, timeoutMs: number, signal: AbortSignal): Promise<CodeResult> {
    const entry = await this.acquire();
    return new Promise<CodeResult>((resolve, reject) => {
      let settled = false;
      const finish = (action: () => void, terminate = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        entry.worker.off("message", onMessage);
        entry.worker.off("error", onError);
        entry.worker.off("exit", onExit);
        if (terminate) {
          this.replace(entry);
          void entry.worker.terminate();
        }
        this.release(entry);
        action();
      };
      const onMessage = (message: { result?: unknown; error?: { code: string; message: string; stack?: string }; console: string[] }) => {
        if (message.error) {
          const error = new WorkflowError(message.error.code, message.error.message, message.error.stack ? { description: message.error.stack.split("\n").slice(0, 6).join("\n") } : {});
          Object.assign(error, { console: message.console });
          finish(() => reject(error));
        } else finish(() => resolve({ result: message.result, console: message.console }));
      };
      const onError = (error: Error & { code?: string }) => finish(() => reject(error.code === "ERR_WORKER_OUT_OF_MEMORY" || /heap|memory/i.test(error.message)
        ? new WorkflowError("code_memory_exceeded", "The code used more memory than allowed (256 MB)")
        : new WorkflowError("code_runtime_error", error.message)), true);
      const onExit = () => finish(() => reject(new WorkflowError("code_memory_exceeded", "The code's worker stopped (memory limit?)")), true);
      const onAbort = () => finish(() => reject(new WorkflowError("canceled", "The execution was canceled")), true);
      const timer = setTimeout(() => finish(() => reject(new WorkflowError("code_timeout", `The code ran longer than ${timeoutMs} ms`)), true), timeoutMs);
      entry.worker.on("message", onMessage);
      entry.worker.on("error", onError);
      entry.worker.on("exit", onExit);
      signal.addEventListener("abort", onAbort, { once: true });
      entry.worker.postMessage(task);
    });
  }

  close(): void {
    for (const entry of this.workers.splice(0)) void entry.worker.terminate();
  }
}

function pool(): JsPool {
  const scope = globalThis as Record<symbol, JsPool | undefined>;
  return (scope[POOL_KEY] ??= new JsPool());
}

export function runJavaScript(task: CodeTask, timeoutMs: number, signal: AbortSignal): Promise<CodeResult> {
  return pool().run(task, timeoutMs, signal);
}

export function closeJavaScriptPool(): void {
  const scope = globalThis as Record<symbol, JsPool | undefined>;
  scope[POOL_KEY]?.close();
  Reflect.deleteProperty(scope, POOL_KEY);
}

export function allowedJsModules(environment: NodeJS.ProcessEnv = process.env): string[] {
  return (environment.P2W_WORKFLOW_JS_ALLOW ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
}
