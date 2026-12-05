// Code · core.code (04-code-node.md): JavaScript in a worker, Python in a subprocess,
// once for all items or once per item, n8n's programming model. Validation of what the code
// returned happens here, in the main thread.

import { allowedJsModules, runJavaScript } from "../code/js-runner.ts";
import { pythonAvailability, runPython } from "../code/py-runner.ts";
import { WorkflowError } from "../errors.ts";
import type { ExecuteContext, NodeType } from "../node-types.ts";
import type { Item } from "../types.ts";

const JS_EXAMPLE = `// Loop over the input items and add a field to each
for (const item of $input.all()) {
  item.json.myNewField = 1;
}

return $input.all();`;

const JS_EACH_EXAMPLE = `// Add a field to this item
$input.item.json.myNewField = 1;

return $input.item;`;

const PY_EXAMPLE = `# Loop over the input items and add a field to each
for item in _input.all():
    item["json"]["my_new_field"] = 1
return _input.all()`;

// W3: the worker's `vm` context keeps code apart from the engine's objects, but is no security
// boundary; like Python, the code has the files and network of the server's user.
const JS_HINT = "JavaScript runs with the files and network of the Pi2Web user";
const SNAPSHOT_LIMIT_BYTES = 16 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toItem(value: unknown, where: string): Item {
  if (!isRecord(value)) {
    throw new WorkflowError("code_invalid_return", `${where} must be an object, e.g. { json: { name: "x" } } or { name: "x" }`);
  }
  if ("json" in value) {
    if (!isRecord(value.json)) throw new WorkflowError("code_invalid_return", `${where}.json must be an object`);
    return { json: value.json, ...(isRecord(value.binary) ? { binary: value.binary as Item["binary"] } : {}) };
  }
  return { json: value };
}

/** The data `$()`, `$vars` … read: a snapshot of what ran, capped at 16 MB. */
function codeContext(ctx: ExecuteContext): { context: Record<string, unknown>; truncated: boolean } {
  let outputs: Record<string, unknown> = Object.fromEntries(Object.entries(ctx.getNodeOutputs()).map(([name, items]) => [name, items.map((item) => ({ json: item.json, ...(item.binary ? { binary: item.binary } : {}) }))]));
  let truncated = false;
  if (Buffer.byteLength(JSON.stringify(outputs), "utf8") > SNAPSHOT_LIMIT_BYTES) {
    outputs = {};
    truncated = true;
  }
  const vars = ctx.evaluateExpression("={{ $vars }}", 0);
  return {
    truncated,
    context: {
      outputs,
      vars: isRecord(vars) ? vars : {},
      env: {},
      workflow: { id: ctx.workflow.id, name: ctx.workflow.name, active: ctx.workflow.active },
      execution: { id: ctx.execution.id, mode: ctx.execution.mode, ...(ctx.execution.resumeUrl ? { resumeUrl: ctx.execution.resumeUrl } : {}) },
      runIndex: ctx.runIndex,
      timezone: ctx.workflow.timezone,
      now: new Date().toISOString(),
    },
  };
}

export const codeNode: NodeType = {
  apiVersion: 1,
  name: "code",
  displayName: "Code",
  description: "Runs JavaScript or Python on the items",
  icon: "builtin:braces",
  group: ["transform"],
  aliases: ["javascript", "python", "script", "function"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  sideEffects: true,
  properties: [
    { name: "language", displayName: "Language", type: "options", default: "javaScript", noDataExpression: true, options: [
      { name: "JavaScript", value: "javaScript" },
      { name: "Python", value: "python", description: "Python 3.10+ on the server" },
    ] },
    { name: "mode", displayName: "Mode", type: "options", default: "runOnceForAllItems", noDataExpression: true, options: [
      { name: "Run once for all items", value: "runOnceForAllItems" },
      { name: "Run once for each item", value: "runOnceForEachItem" },
    ] },
    { name: "jsCode", displayName: "JavaScript", type: "code", default: JS_EXAMPLE, noDataExpression: true, typeOptions: { editor: "javaScript", rows: 14 }, displayOptions: { show: { language: ["javaScript"], mode: ["runOnceForAllItems"] } }, hint: JS_HINT },
    { name: "jsCodeEach", displayName: "JavaScript", type: "code", default: JS_EACH_EXAMPLE, noDataExpression: true, typeOptions: { editor: "javaScript", rows: 14 }, displayOptions: { show: { language: ["javaScript"], mode: ["runOnceForEachItem"] } }, hint: JS_HINT },
    { name: "pythonCode", displayName: "Python", type: "code", default: PY_EXAMPLE, noDataExpression: true, typeOptions: { editor: "python", rows: 14 }, displayOptions: { show: { language: ["python"] } }, hint: "Python runs with the files and network of the Pi2Web user" },
    { name: "timeoutMs", displayName: "Timeout (ms)", type: "number", default: 30_000, noDataExpression: true, typeOptions: { minValue: 100, maxValue: 600_000 } },
  ],
  async execute(ctx) {
    const input = ctx.getInputData();
    const language = ctx.getNodeParameter<string>("language", 0, "javaScript");
    const mode = ctx.getNodeParameter<string>("mode", 0, "runOnceForAllItems") === "runOnceForEachItem" ? "runOnceForEachItem" : "runOnceForAllItems";
    const timeoutMs = Math.min(600_000, Math.max(100, Math.floor(Number(ctx.getNodeParameter<number>("timeoutMs", 0, 30_000))) || 30_000));
    // Code is never an expression: the raw parameter is what runs.
    const raw = language === "python" ? ctx.node.parameters.pythonCode : mode === "runOnceForEachItem" ? ctx.node.parameters.jsCodeEach : ctx.node.parameters.jsCode;
    const code = typeof raw === "string" ? raw : language === "python" ? PY_EXAMPLE : mode === "runOnceForEachItem" ? JS_EACH_EXAMPLE : JS_EXAMPLE;
    if (mode === "runOnceForEachItem" && input.length === 0) return [[]];
    const { context, truncated } = codeContext(ctx);
    if (truncated) ctx.addHint("The data of earlier nodes is over 16 MB: only $input is available", "warning");
    const items = input.map((item) => ({ json: structuredClone(item.json), ...(item.binary ? { binary: item.binary } : {}) }));
    let outcome: { result: unknown; console: string[] };
    try {
      outcome = language === "python"
        ? await runPython({ code, mode, items, context }, timeoutMs, ctx.signal)
        : await runJavaScript({ code, mode, items, context, allowModules: allowedJsModules(), ...(process.env.P2W_WORKFLOW_JS_MODULES_DIR ? { modulesDir: process.env.P2W_WORKFLOW_JS_MODULES_DIR } : {}) }, timeoutMs, ctx.signal);
    } catch (error) {
      const lines = (error as { console?: string[] }).console;
      if (lines?.length) ctx.addConsoleOutput(lines);
      throw error;
    }
    if (outcome.console.length) ctx.addConsoleOutput(outcome.console);
    if (mode === "runOnceForEachItem") {
      const results = Array.isArray(outcome.result) ? outcome.result : [];
      const output: Item[] = [];
      results.forEach((value, itemIndex) => {
        if (value === null || value === undefined) return;
        output.push({ ...toItem(value, `The returned value of item ${itemIndex}`), pairedItem: { item: itemIndex } });
      });
      return [output];
    }
    if (outcome.result === null || outcome.result === undefined) return [[]];
    const list = Array.isArray(outcome.result) ? outcome.result : isRecord(outcome.result) ? [outcome.result] : null;
    if (!list) throw new WorkflowError("code_invalid_return", "Return a list of items, e.g. return [{ json: { name: \"x\" } }] or return $input.all()");
    return [list.map((value, index) => toItem(value, `Item ${index}`))];
  },
};

/** For the NDV: whether Python can run here (04 §4). */
export function codeLanguages(): { javaScript: true; python: { ok: boolean; version?: string; reason?: string } } {
  return { javaScript: true, python: pythonAvailability() };
}
