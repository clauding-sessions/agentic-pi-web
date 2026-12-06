// The Code node's JavaScript runner (04 §3): each run is a Node process of its own, in the OS
// sandbox where there is one (code-sandbox.ts, T11.1/3), with a 256 MB heap. Inside it the
// author's code runs in a `vm` context that holds n8n's globals ($input, $json, $() …); the
// process, not the context, is the boundary. The runner's source is a string passed with `-e`,
// so no bundler has to know about an entry.

import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { WorkflowError } from "../errors.ts";
import { installationDir } from "./code-sandbox.ts";
import { RESULT_PREFIX, runInChild, type CodeRun } from "./run-child.ts";

export interface CodeTask {
  code: string;
  mode: "runOnceForAllItems" | "runOnceForEachItem";
  items: { json: unknown; binary?: unknown }[];
  /** Read-only data for $(), $vars, $workflow, $execution … */
  context: Record<string, unknown>;
  /** Modules `require()` may load (P2W_WORKFLOW_JS_ALLOW). */
  allowModules: string[];
  /** Where those modules are found; the server's working folder when left out. */
  modulesDir?: string;
  /** Whether the code may reach the network (the sandbox's; without one it always can). */
  network?: boolean;
}

export type CodeResult = CodeRun;

const RUNNER = String.raw`
const vm = require("vm");
const { createRequire } = require("module");
const path = require("path");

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

const lines = [];
const out = process.stdout;
function emit(payload) {
  payload.console = lines;
  out.write("${RESULT_PREFIX}" + JSON.stringify(payload) + "\n", () => process.exit(0));
}

async function main(task) {
  const optional = (file) => { if (!file) return undefined; try { return require(file); } catch { return undefined; } };
  const luxon = optional(task.luxon);
  const jmespath = optional(task.jmespath);
  const log = (...args) => { if (lines.length < 200) lines.push(args.map(format).join(" ").slice(0, 2048)); };
  const allowed = new Set(task.allowModules);
  const baseRequire = createRequire(path.join(task.modulesDir || process.cwd(), "index.js"));
  const guardedRequire = (name) => {
    if (!allowed.has(name)) throw new Error("Module '" + name + "' is not allowed (P2W_WORKFLOW_JS_ALLOW)");
    return baseRequire(name);
  };
  const ctx = task.context;
  const source = "(async () => {\n" + task.code + "\n})()";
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
    return await new vm.Script(source, { filename: "Code", lineOffset: -1 }).runInContext(context);
  };
  try {
    // Syntax errors first, with their position.
    new vm.Script(source, { filename: "Code", lineOffset: -1 });
  } catch (error) {
    return emit({ error: { code: "code_syntax_error", message: String(error && error.message || error) } });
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
    emit({ result: JSON.parse(JSON.stringify(result === undefined ? null : result)) });
  } catch (error) {
    const stack = String(error && error.stack || "");
    const line = /Code:(\d+)/.exec(stack);
    emit({ error: { code: "code_runtime_error", message: String(error && error.message || error) + (line ? " [line " + line[1] + "]" : ""), description: stack.split("\n").slice(0, 6).join("\n") } });
  }
}

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => { main(JSON.parse(input)); });
`;

const localRequire = createRequire(import.meta.url);

/** A dependency's main file and its package folder (`…/node_modules/<name>`), or none when it is not installed. */
function dependency(name: string): { file: string; dir: string } | undefined {
  try {
    const file = localRequire.resolve(name);
    const marker = `${sep}node_modules${sep}${name}${sep}`;
    const at = file.lastIndexOf(marker);
    return { file, dir: at === -1 ? dirname(file) : file.slice(0, at + marker.length - 1) };
  } catch {
    return undefined;
  }
}

export function runJavaScript(task: CodeTask, timeoutMs: number, signal: AbortSignal): Promise<CodeResult> {
  const luxon = dependency("luxon");
  const jmespath = dependency("jmespath");
  const modulesDir = task.modulesDir ?? process.cwd();
  const readable = [installationDir(process.execPath), ...[luxon, jmespath].flatMap((found) => (found ? [found.dir] : [])), ...(task.allowModules.length ? [modulesDir] : [])];
  return runInChild({
    command: [process.execPath, "--max-old-space-size=256", "-e", RUNNER],
    network: task.network ?? false,
    readable,
    input: {
      code: task.code,
      mode: task.mode,
      items: task.items,
      context: task.context,
      allowModules: task.allowModules,
      modulesDir: join(modulesDir),
      ...(luxon ? { luxon: luxon.file } : {}),
      ...(jmespath ? { jmespath: jmespath.file } : {}),
    },
    timeoutMs,
    signal,
    unavailable: "Node.js could not start",
    stopped: (code, killedBy, stderr) => /heap out of memory|Allocation failed/i.test(stderr)
      ? new WorkflowError("code_memory_exceeded", "The code used more memory than allowed (256 MB)")
      : new WorkflowError("code_runtime_error", `JavaScript stopped (${killedBy ?? `exit ${String(code)}`}): ${stderr.trim().split("\n").pop() ?? ""}`),
  });
}

export function allowedJsModules(environment: NodeJS.ProcessEnv = process.env): string[] {
  return (environment.P2W_WORKFLOW_JS_ALLOW ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
}
