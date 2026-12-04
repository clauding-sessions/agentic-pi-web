// Error Trigger, Execute Workflow Trigger, Execute Workflow and Stop and Error
// (07-triggers.md §5–§6, 05-core-nodes.md). The engine starts the first two; neither needs the
// workflow to be active (n8n behaviour).

import { WorkflowError } from "../errors.ts";
import type { NodeType } from "../node-types.ts";
import type { Item, ParameterValue, Params, WorkflowNode } from "../types.ts";

export const errorTrigger: NodeType = {
  apiVersion: 1,
  name: "errorTrigger",
  displayName: "Error Trigger",
  description: "Runs when another workflow fails and names this one as its error workflow",
  icon: "builtin:alert-octagon",
  group: ["trigger"],
  aliases: ["error", "failure", "alert", "on error"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [{ type: "main" }],
  properties: [],
  trigger: {
    invokedOnly: true,
    async manualTrigger(ctx) {
      return [{
        json: {
          execution: { id: "example", url: "", retryOf: null, error: { message: "Example error", node: "Node", code: "example" }, lastNodeExecuted: "Node", mode: "trigger" },
          workflow: { id: ctx.workflow.id, name: ctx.workflow.name },
          trigger: { node: "Schedule Trigger" },
        },
      }];
    },
  },
};

type FieldType = "string" | "number" | "boolean" | "array" | "object" | "any";

interface InputField {
  name: string;
  type: FieldType;
}

function inputFields(params: Params): InputField[] {
  const raw = params.fields as { values?: unknown } | undefined;
  const values = Array.isArray(raw?.values) ? raw.values : [];
  return values
    .map((entry) => (entry && typeof entry === "object" ? entry as Record<string, unknown> : {}))
    .filter((entry) => typeof entry.name === "string" && entry.name.trim())
    .map((entry) => ({ name: String(entry.name).trim(), type: (["string", "number", "boolean", "array", "object"].includes(String(entry.type)) ? entry.type : "any") as FieldType }));
}

function coerce(value: unknown, type: FieldType): unknown {
  if (value === undefined || value === null || type === "any") return value ?? null;
  switch (type) {
    case "string": return typeof value === "string" ? value : typeof value === "object" ? JSON.stringify(value) : String(value);
    case "number": {
      const number = typeof value === "number" ? value : Number(value);
      return Number.isFinite(number) ? number : null;
    }
    case "boolean": return typeof value === "boolean" ? value : value === "true" || value === 1 || value === "1";
    case "array": return Array.isArray(value) ? value : [value];
    case "object": return typeof value === "object" && !Array.isArray(value) ? value : { value };
  }
}

/** Maps caller items onto the trigger's input schema (`inputSource: fields`), else passes them through. */
export function mapSubWorkflowInput(trigger: Pick<WorkflowNode, "parameters">, items: Item[]): Item[] {
  const params = trigger.parameters;
  if (params.inputSource !== "fields") return items.map((item, index) => ({ json: item.json, ...(item.binary ? { binary: item.binary } : {}), pairedItem: { item: index } }));
  const fields = inputFields(params);
  return items.map((item, index) => ({
    json: Object.fromEntries(fields.map((field) => [field.name, coerce(item.json[field.name], field.type)])),
    pairedItem: { item: index },
  }));
}

export const executeWorkflowTrigger: NodeType = {
  apiVersion: 1,
  name: "executeWorkflowTrigger",
  displayName: "Execute Workflow Trigger",
  description: "Runs when another workflow calls this one",
  icon: "builtin:log-in",
  group: ["trigger"],
  aliases: ["sub-workflow", "subworkflow", "called by", "when called"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [{ type: "main" }],
  properties: [
    {
      name: "inputSource",
      displayName: "Input data",
      type: "options",
      default: "passthrough",
      noDataExpression: true,
      options: [
        { name: "Accept all data", value: "passthrough" },
        { name: "Define fields", value: "fields" },
        { name: "Example JSON", value: "jsonExample" },
      ],
    },
    {
      name: "fields",
      displayName: "Fields",
      type: "fixedCollection",
      typeOptions: { multipleValues: true },
      default: {},
      displayOptions: { show: { inputSource: ["fields"] } },
      options: [{
        name: "values",
        displayName: "Field",
        type: "collection",
        default: {},
        options: [
          { name: "name", displayName: "Name", type: "string", default: "" },
          {
            name: "type",
            displayName: "Type",
            type: "options",
            default: "string",
            options: [
              { name: "String", value: "string" },
              { name: "Number", value: "number" },
              { name: "Boolean", value: "boolean" },
              { name: "Array", value: "array" },
              { name: "Object", value: "object" },
              { name: "Any", value: "any" },
            ],
          },
        ],
      }],
    },
    { name: "jsonExample", displayName: "Example JSON", type: "json", default: "{\n  \"text\": \"\"\n}", displayOptions: { show: { inputSource: ["jsonExample"] } } },
  ],
  trigger: {
    invokedOnly: true,
    async manualTrigger(ctx) {
      const source = ctx.getNodeParameter<string>("inputSource", "passthrough");
      if (source === "jsonExample") {
        try {
          const parsed: unknown = JSON.parse(String(ctx.getNodeParameter("jsonExample", "{}")));
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return [{ json: parsed as Record<string, unknown> }];
        } catch {
          // fall through to an empty item
        }
      }
      if (source === "fields") {
        const fields = inputFields({ fields: ctx.getNodeParameter<ParameterValue>("fields", {}) } as Params);
        return [{ json: Object.fromEntries(fields.map((field) => [field.name, null])) }];
      }
      return [{ json: {} }];
    },
  },
};

export const executeWorkflow: NodeType = {
  apiVersion: 1,
  name: "executeWorkflow",
  displayName: "Execute Workflow",
  description: "Runs another workflow and returns its result",
  icon: "builtin:workflow-call",
  group: ["flow"],
  aliases: ["sub-workflow", "subworkflow", "call workflow", "run workflow"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  properties: [
    {
      name: "source",
      displayName: "Source",
      type: "options",
      default: "database",
      noDataExpression: true,
      options: [
        { name: "A saved workflow", value: "database" },
        { name: "Workflow JSON", value: "parameter" },
      ],
    },
    {
      name: "workflowId",
      displayName: "Workflow",
      type: "string",
      default: "",
      required: true,
      typeOptions: { loadOptionsMethod: "workflows" },
      displayOptions: { show: { source: ["database"] } },
    },
    { name: "workflowJson", displayName: "Workflow JSON", type: "json", default: "", required: true, displayOptions: { show: { source: ["parameter"] } } },
    {
      name: "mode",
      displayName: "Mode",
      type: "options",
      default: "once",
      noDataExpression: true,
      options: [
        { name: "Run once with all items", value: "once" },
        { name: "Run once for each item", value: "each" },
      ],
    },
    { name: "waitForCompletion", displayName: "Wait for the sub-workflow", type: "boolean", default: true },
  ],
  async execute(ctx) {
    const items = ctx.getInputData();
    const mode = ctx.getNodeParameter<string>("mode", 0, "once");
    const wait = ctx.getNodeParameter<boolean>("waitForCompletion", 0, true);
    const target = (itemIndex: number) => {
      const source = ctx.getNodeParameter<string>("source", itemIndex, "database");
      if (source === "parameter") {
        const raw = ctx.getNodeParameter<unknown>("workflowJson", itemIndex, "");
        try {
          return { workflow: typeof raw === "string" ? JSON.parse(raw) as unknown : raw };
        } catch {
          throw new WorkflowError("invalid_parameter", "Workflow JSON is not valid JSON", { itemIndex });
        }
      }
      const raw = ctx.getNodeParameter<unknown>("workflowId", itemIndex, "");
      const id = raw && typeof raw === "object" && "value" in raw ? String((raw as { value: unknown }).value) : String(raw ?? "");
      if (!id.trim()) throw new WorkflowError("invalid_parameter", "Choose a workflow to execute", { itemIndex });
      return { workflowId: id.trim() };
    };
    // A sub-workflow that waits parks this execution too (WaitRequest.subExecution); its end
    // resumes it here. `state` keeps the finished batches across the wait.
    const state = ctx.getNodeContext() as { next?: number; outputs?: Item[]; pending?: string };
    const resumed = ctx.getResumeData()?.subExecution;
    const finish = (status: string | undefined, error: { message: string; code?: string } | undefined, executionId: string, itemIndex: number, produced: Item[] | undefined): Item[] => {
      if (status !== "success") {
        throw new WorkflowError(error?.code ?? "subworkflow_failed", `Sub-workflow failed: ${error?.message ?? status ?? "unknown error"}`, {
          itemIndex,
          description: `Execution ${executionId}`,
        });
      }
      return produced ?? [];
    };
    const call = async (batch: Item[], itemIndex: number): Promise<Item[]> => {
      if (resumed && state.pending === resumed.executionId) {
        delete state.pending;
        return finish(resumed.status, resumed.error, resumed.executionId, itemIndex, ctx.getResumeData()?.items);
      }
      const result = await ctx.executeWorkflow({ ...target(itemIndex), items: batch, waitForCompletion: wait });
      if (!wait) return batch;
      if (result.status === "waiting") {
        state.pending = result.executionId;
        ctx.putExecutionToWait({ subExecution: result.executionId, reason: `Waiting for sub-workflow execution ${result.executionId}` });
      }
      return finish(result.status, result.error, result.executionId, itemIndex, result.items);
    };
    const pairItems = (produced: Item[], pairedItem: Item["pairedItem"]): Item[] => produced.map((item) => ({ json: item.json, ...(item.binary ? { binary: item.binary } : {}), ...(pairedItem ? { pairedItem } : {}) }));
    if (mode === "each") {
      state.outputs ??= [];
      for (let index = state.next ?? 0; index < items.length; index += 1) {
        const item = items[index];
        if (!item) break;
        const produced = await call([item], index);
        state.outputs.push(...pairItems(produced, { item: index }));
        state.next = index + 1;
      }
      const output = state.outputs;
      delete state.outputs;
      delete state.next;
      return [output];
    }
    const produced = await call(items, 0);
    if (!wait) return [items];
    return [pairItems(produced, items.map((_, index) => ({ item: index })))];
  },
};

export const stopAndError: NodeType = {
  apiVersion: 1,
  name: "stopAndError",
  displayName: "Stop and Error",
  description: "Ends the execution with an error (and starts the error workflow)",
  icon: "builtin:octagon",
  group: ["flow"],
  aliases: ["throw", "fail", "abort", "raise"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [],
  properties: [
    {
      name: "errorType",
      displayName: "Error type",
      type: "options",
      default: "message",
      options: [
        { name: "Error message", value: "message" },
        { name: "Error object", value: "object" },
      ],
    },
    { name: "errorMessage", displayName: "Error message", type: "string", default: "", required: true, displayOptions: { show: { errorType: ["message"] } } },
    { name: "errorObject", displayName: "Error object", type: "json", default: "{\n  \"message\": \"\",\n  \"code\": \"\"\n}", displayOptions: { show: { errorType: ["object"] } } },
  ],
  async execute(ctx) {
    if (ctx.getNodeParameter<string>("errorType", 0, "message") === "object") {
      const raw = ctx.getNodeParameter<unknown>("errorObject", 0, {});
      let value: Record<string, unknown>;
      try {
        value = (typeof raw === "string" ? JSON.parse(raw) : raw) as Record<string, unknown>;
      } catch {
        throw new WorkflowError("invalid_parameter", "Error object is not valid JSON");
      }
      throw new WorkflowError(typeof value.code === "string" && value.code ? value.code : "stop_and_error", typeof value.message === "string" && value.message ? value.message : "Workflow stopped", {
        ...(typeof value.description === "string" ? { description: value.description } : {}),
      });
    }
    throw new WorkflowError("stop_and_error", String(ctx.getNodeParameter("errorMessage", 0, "") || "Workflow stopped"));
  },
};
