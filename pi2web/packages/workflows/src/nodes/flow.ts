// Flow nodes of P4 (05-core-nodes.md): Switch, Filter, Loop Over Items, Wait.

import { WorkflowError } from "../errors.ts";
import type { ExecuteContext, NodeType, PortSpec } from "../node-types.ts";
import type { Item, Params } from "../types.ts";
import { EMPTY_CONDITION_GROUP, evaluateConditionGroup, type ConditionGroup } from "./conditions.ts";

function withItemIndex<T>(itemIndex: number, run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error && typeof error === "object") (error as { itemIndex?: number }).itemIndex ??= itemIndex;
    throw error;
  }
}

// ---- Switch --------------------------------------------------------------------------------

interface SwitchRule {
  conditions?: ConditionGroup;
  renameOutput?: boolean;
  outputKey?: string;
}

function switchRules(params: Params): SwitchRule[] {
  const rules = (params.rules as { values?: SwitchRule[] } | undefined)?.values;
  return Array.isArray(rules) ? rules : [];
}

function switchOutputNames(params: Params): string[] {
  if (params.mode === "expression") {
    const count = Math.min(Math.max(Math.floor(Number(params.numberOutputs ?? 4)) || 4, 1), 20);
    return Array.from({ length: count }, (_, index) => String(index));
  }
  const names = switchRules(params).map((rule, index) => (rule.renameOutput && rule.outputKey ? String(rule.outputKey) : String(index)));
  const fallback = (params.options as { fallbackOutput?: string } | undefined)?.fallbackOutput;
  if (fallback === "extra") names.push("Fallback");
  return names.length ? names : ["0"];
}

export const switchNode: NodeType = {
  apiVersion: 1,
  name: "switch",
  displayName: "Switch",
  description: "Routes items to different outputs by rules or an expression",
  icon: "builtin:split",
  group: ["flow"],
  aliases: ["router", "case", "route"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: (params) => switchOutputNames(params).map((name): PortSpec => ({ type: "main", displayName: name })),
  outputNames: switchOutputNames,
  properties: [
    { name: "mode", displayName: "Mode", type: "options", default: "rules", noDataExpression: true, options: [
      { name: "Rules", value: "rules", description: "Each rule is an output" },
      { name: "Expression", value: "expression", description: "An expression returns the output index" },
    ] },
    {
      name: "rules",
      displayName: "Routing rules",
      type: "fixedCollection",
      typeOptions: { multipleValues: true },
      default: { values: [{ conditions: EMPTY_CONDITION_GROUP as never }] },
      displayOptions: { show: { mode: ["rules"] } },
      options: [{
        name: "values",
        displayName: "Rule",
        type: "collection",
        default: {},
        options: [
          { name: "conditions", displayName: "Conditions", type: "filter", default: EMPTY_CONDITION_GROUP as never },
          { name: "renameOutput", displayName: "Name the output", type: "boolean", default: false },
          { name: "outputKey", displayName: "Output name", type: "string", default: "", displayOptions: { show: { renameOutput: [true] } } },
        ],
      }],
    },
    {
      name: "options",
      displayName: "Options",
      type: "collection",
      default: {},
      displayOptions: { show: { mode: ["rules"] } },
      options: [
        { name: "fallbackOutput", displayName: "Fallback output", type: "options", default: "none", options: [
          { name: "None (drop the item)", value: "none" },
          { name: "Extra output", value: "extra" },
          { name: "Output 0", value: "0" },
        ] },
        { name: "allMatchingOutputs", displayName: "Send to all matching outputs", type: "boolean", default: false },
      ],
    },
    { name: "numberOutputs", displayName: "Number of outputs", type: "number", default: 4, noDataExpression: true, typeOptions: { minValue: 1, maxValue: 20 }, displayOptions: { show: { mode: ["expression"] } } },
    { name: "output", displayName: "Output index", type: "number", default: 0, hint: "An expression per item, e.g. {{ $json.priority === 'high' ? 0 : 1 }}", displayOptions: { show: { mode: ["expression"] } } },
  ],
  async execute(ctx) {
    const items = ctx.getInputData();
    const mode = ctx.getNodeParameter<string>("mode", 0, "rules");
    if (mode === "expression") {
      const count = Math.min(Math.max(Math.floor(Number(ctx.getNodeParameter<number>("numberOutputs", 0, 4))) || 4, 1), 20);
      const outputs: Item[][] = Array.from({ length: count }, () => []);
      items.forEach((item, itemIndex) => withItemIndex(itemIndex, () => {
        const index = Number(ctx.getNodeParameter<number>("output", itemIndex, 0));
        if (!Number.isInteger(index) || index < 0 || index >= count) {
          throw new WorkflowError("invalid_parameter", `Output index ${String(index)} does not exist (0–${count - 1})`, { itemIndex });
        }
        outputs[index]?.push({ ...item, pairedItem: { item: itemIndex } });
      }));
      return outputs;
    }
    const ruleCount = Math.max(switchRules(ctx.node.parameters).length, 1);
    const options = ctx.getNodeParameter<{ fallbackOutput?: string; allMatchingOutputs?: boolean }>("options", 0, {}) ?? {};
    const fallback = options.fallbackOutput ?? "none";
    const outputs: Item[][] = Array.from({ length: ruleCount + (fallback === "extra" ? 1 : 0) }, () => []);
    items.forEach((item, itemIndex) => withItemIndex(itemIndex, () => {
      const rules = ctx.getNodeParameter<{ values?: SwitchRule[] }>("rules", itemIndex, {})?.values ?? [];
      let matched = false;
      for (const [index, rule] of rules.entries()) {
        if (!evaluateConditionGroup(rule.conditions)) continue;
        outputs[index]?.push({ ...item, pairedItem: { item: itemIndex } });
        matched = true;
        if (!options.allMatchingOutputs) break;
      }
      if (matched) return;
      if (fallback === "extra") outputs[ruleCount]?.push({ ...item, pairedItem: { item: itemIndex } });
      else if (fallback === "0") outputs[0]?.push({ ...item, pairedItem: { item: itemIndex } });
    }));
    return outputs;
  },
};

// ---- Filter --------------------------------------------------------------------------------

function filterOutputs(params: Params): PortSpec[] {
  const discarded = (params.options as { discardedOutput?: boolean } | undefined)?.discardedOutput === true;
  return discarded ? [{ type: "main", displayName: "Kept" }, { type: "main", displayName: "Discarded" }] : [{ type: "main" }];
}

export const filterNode: NodeType = {
  apiVersion: 1,
  name: "filter",
  displayName: "Filter",
  description: "Keeps only the items that match the conditions",
  icon: "builtin:split",
  group: ["flow"],
  aliases: ["where", "keep"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: filterOutputs,
  outputNames: (params) => (filterOutputs(params).length > 1 ? ["Kept", "Discarded"] : []),
  properties: [
    { name: "conditions", displayName: "Conditions", type: "filter", default: EMPTY_CONDITION_GROUP as never },
    { name: "options", displayName: "Options", type: "collection", default: {}, options: [
      { name: "discardedOutput", displayName: "Output for discarded items", type: "boolean", default: false },
    ] },
  ],
  async execute(ctx) {
    const kept: Item[] = [];
    const discarded: Item[] = [];
    ctx.getInputData().forEach((item, itemIndex) => withItemIndex(itemIndex, () => {
      const group = ctx.getNodeParameter<ConditionGroup>("conditions", itemIndex);
      (evaluateConditionGroup(group) ? kept : discarded).push({ ...item, pairedItem: { item: itemIndex } });
    }));
    const withDiscarded = ctx.getNodeParameter<{ discardedOutput?: boolean }>("options", 0, {})?.discardedOutput === true;
    return withDiscarded ? [kept, discarded] : [kept];
  },
};

// ---- Loop Over Items -----------------------------------------------------------------------

/**
 * Keys with a leading underscore are the node's own; the rest is what
 * `$('Loop Over Items').context` shows (n8n's names).
 */
interface LoopState {
  _remaining?: Item[];
  _results?: Item[];
  _runs?: number;
  noItemsLeft?: boolean;
  currentRunIndex?: number;
  maxRunIndex?: number;
  done?: boolean;
  /** Before the underscore names: a parked execution may still carry these. */
  remaining?: Item[];
  results?: Item[];
  runs?: number;
}

export const loopOverItemsNode: NodeType = {
  apiVersion: 1,
  name: "loopOverItems",
  displayName: "Loop Over Items",
  description: "Runs the following nodes batch by batch; connect the end of the loop back to it",
  icon: "builtin:workflow-call",
  group: ["flow"],
  aliases: ["split in batches", "batch", "for each", "iterate"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main", displayName: "done" }, { type: "main", displayName: "loop" }],
  outputNames: ["done", "loop"],
  properties: [
    { name: "batchSize", displayName: "Batch size", type: "number", default: 1, typeOptions: { minValue: 1 } },
    { name: "options", displayName: "Options", type: "collection", default: {}, options: [
      { name: "reset", displayName: "Reset", type: "boolean", default: false, description: "Start over with the incoming items (an expression decides per run)" },
    ] },
  ],
  async execute(ctx: ExecuteContext) {
    const input = ctx.getInputData();
    const state = ctx.getNodeContext() as LoopState;
    if (state.remaining && !state._remaining) {
      state._remaining = state.remaining;
      state._results = state.results;
      state._runs = state.runs;
      delete state.remaining;
      delete state.results;
      delete state.runs;
    }
    const size = Math.max(1, Math.floor(Number(ctx.getNodeParameter<number>("batchSize", 0, 1))) || 1);
    const reset = ctx.getNodeParameter<{ reset?: boolean }>("options", 0, {})?.reset === true;
    if (!state._remaining || reset) {
      // First run: the input is the list to loop over.
      state._remaining = input.map((item, index) => ({ json: item.json, ...(item.binary ? { binary: item.binary } : {}), pairedItem: { item: index } }));
      state._results = [];
      state._runs = 0;
      state.maxRunIndex = Math.ceil(state._remaining.length / size);
    } else {
      // A run from the loop's end: its items are this batch's results.
      state._results = [...(state._results ?? []), ...input.map((item) => ({ json: item.json, ...(item.binary ? { binary: item.binary } : {}) }))];
    }
    state.currentRunIndex = state._runs ?? 0;
    state._runs = (state._runs ?? 0) + 1;
    if (state._remaining.length === 0) {
      const results = state._results ?? [];
      delete state._remaining;
      delete state._results;
      delete state._runs;
      state.noItemsLeft = true;
      state.done = true;
      return [results.map((item, index) => ({ ...item, pairedItem: { item: Math.min(index, Math.max(input.length - 1, 0)) } })), []];
    }
    const batch = state._remaining.splice(0, size);
    state.noItemsLeft = state._remaining.length === 0;
    state.done = false;
    return [[], batch.map((item, index) => ({ ...item, pairedItem: { item: Math.min(index, Math.max(input.length - 1, 0)) } }))];
  },
};

// ---- Wait ----------------------------------------------------------------------------------

const HOUR_MS = 3_600_000;
const UNIT_MS: Record<string, number> = { seconds: 1000, minutes: 60_000, hours: HOUR_MS, days: 86_400_000 };
/** Shorter waits stay in the process with their slot (n8n's threshold). */
export const IN_PROCESS_WAIT_MS = 65_000;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new WorkflowError("canceled", "The execution was canceled"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new WorkflowError("canceled", "The execution was canceled"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function parseTime(value: unknown, label: string): number {
  const time = value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(String(value ?? ""));
  if (!Number.isFinite(time)) throw new WorkflowError("invalid_parameter", `${label} is not a valid date and time`);
  return time;
}

export const waitNode: NodeType = {
  apiVersion: 1,
  name: "wait",
  displayName: "Wait",
  description: "Waits for a time, until a date, or for a call of its resume URL",
  icon: "builtin:clock",
  group: ["flow"],
  aliases: ["delay", "sleep", "pause", "resume"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  properties: [
    { name: "resume", displayName: "Resume", type: "options", default: "timeInterval", noDataExpression: true, options: [
      { name: "After a time interval", value: "timeInterval" },
      { name: "At a specific time", value: "specificTime" },
      { name: "On a webhook call", value: "webhook", description: "Call $execution.resumeUrl to continue" },
    ] },
    { name: "amount", displayName: "Amount", type: "number", default: 1, typeOptions: { minValue: 0, numberPrecision: 2 }, displayOptions: { show: { resume: ["timeInterval"] } } },
    { name: "unit", displayName: "Unit", type: "options", default: "hours", displayOptions: { show: { resume: ["timeInterval"] } }, options: [
      { name: "Seconds", value: "seconds" },
      { name: "Minutes", value: "minutes" },
      { name: "Hours", value: "hours" },
      { name: "Days", value: "days" },
    ] },
    { name: "dateTime", displayName: "Date and time", type: "dateTime", default: "", displayOptions: { show: { resume: ["specificTime"] } } },
    { name: "httpMethod", displayName: "HTTP method", type: "options", default: "POST", displayOptions: { show: { resume: ["webhook"] } }, options: [
      { name: "GET", value: "GET" },
      { name: "POST", value: "POST" },
      { name: "PUT", value: "PUT" },
      { name: "PATCH", value: "PATCH" },
      { name: "DELETE", value: "DELETE" },
      { name: "Any", value: "ALL" },
    ] },
    { name: "responseMode", displayName: "Respond", type: "options", default: "onReceived", displayOptions: { show: { resume: ["webhook"] } }, options: [
      { name: "Immediately", value: "onReceived" },
      { name: "When the last node finishes", value: "lastNode" },
    ] },
    { name: "limitWaitTime", displayName: "Limit the wait time", type: "boolean", default: false, displayOptions: { show: { resume: ["webhook"] } } },
    { name: "resumeAmount", displayName: "Continue after", type: "number", default: 1, displayOptions: { show: { resume: ["webhook"], limitWaitTime: [true] } } },
    { name: "resumeUnit", displayName: "Unit", type: "options", default: "hours", displayOptions: { show: { resume: ["webhook"], limitWaitTime: [true] } }, options: [
      { name: "Minutes", value: "minutes" },
      { name: "Hours", value: "hours" },
      { name: "Days", value: "days" },
    ] },
  ],
  async execute(ctx) {
    const input = ctx.getInputData();
    const resumed = ctx.getResumeData();
    if (resumed) {
      // The webhook's request is the output; after a time (or a timeout) the input goes on.
      if (resumed.items?.length) return [resumed.items];
      return [input];
    }
    const resume = ctx.getNodeParameter<string>("resume", 0, "timeInterval");
    if (resume === "webhook") {
      const limit = ctx.getNodeParameter<boolean>("limitWaitTime", 0, false);
      const amount = Number(ctx.getNodeParameter<number>("resumeAmount", 0, 1));
      const unit = UNIT_MS[ctx.getNodeParameter<string>("resumeUnit", 0, "hours")] ?? HOUR_MS;
      return ctx.putExecutionToWait({
        ...(limit ? { waitTill: new Date(Date.now() + Math.max(0, amount) * unit).toISOString() } : {}),
        webhook: {
          method: ctx.getNodeParameter<string>("httpMethod", 0, "POST"),
          responseMode: ctx.getNodeParameter<string>("responseMode", 0, "onReceived") === "lastNode" ? "lastNode" : "onReceived",
        },
        reason: "webhook",
      });
    }
    let until: number;
    if (resume === "specificTime") {
      until = parseTime(ctx.getNodeParameter("dateTime", 0, ""), "The date and time");
    } else {
      const amount = Number(ctx.getNodeParameter<number>("amount", 0, 1));
      if (!Number.isFinite(amount) || amount < 0) throw new WorkflowError("invalid_parameter", "The amount must be 0 or more");
      until = Date.now() + amount * (UNIT_MS[ctx.getNodeParameter<string>("unit", 0, "hours")] ?? HOUR_MS);
    }
    const ms = until - Date.now();
    if (ms <= 0) return [input];
    if (ms < IN_PROCESS_WAIT_MS) {
      await sleep(ms, ctx.signal);
      return [input];
    }
    return ctx.putExecutionToWait({ waitTill: new Date(until).toISOString(), reason: "time" });
  },
};

export const FLOW_NODES: readonly NodeType[] = [switchNode, filterNode, loopOverItemsNode, waitNode];
