// Evaluations (plan §2.1, P6): the Evaluation Trigger feeds one dataset row per run
// (mode `evaluation`); the Evaluation node scores the run (Set metrics) or splits evaluation runs
// from normal ones (Check if evaluating). lib/workflows/evaluations.ts runs the dataset.

import { WorkflowError } from "../errors.ts";
import type { NodeType } from "../node-types.ts";
import type { Item } from "../types.ts";

export const EVALUATION_TRIGGER_TYPE = "pi.evaluationTrigger";
export const EVALUATION_NODE_TYPE = "core.evaluation";

/** The dataset of a workflow, for a manual run of the trigger (set by the workflow service). */
let datasetReader: ((workflowId: string) => { input: Record<string, unknown>; expected?: unknown }[]) | undefined;
export function registerEvaluationDatasets(reader: typeof datasetReader): void {
  datasetReader = reader;
}

/** The trigger item of a dataset row: its input fields plus `expected`. */
export function rowItem(row: { input: Record<string, unknown>; expected?: unknown }, index: number): Item {
  return { json: { ...row.input, ...(row.expected !== undefined ? { expected: row.expected as never } : {}), _row: index } };
}

export const evaluationTrigger: NodeType = {
  apiVersion: 1,
  name: "evaluationTrigger",
  displayName: "Evaluation Trigger",
  description: "Runs the workflow once per row of its test dataset",
  icon: "builtin:flask",
  group: ["trigger"],
  aliases: ["evaluation", "test dataset", "eval", "benchmark"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [{ type: "main" }],
  properties: [
    {
      name: "datasetNotice",
      displayName: "Edit the rows in the editor's Evaluations tab. Each row starts one run; its fields and \"expected\" are this node's output.",
      type: "notice",
      default: "",
    },
  ],
  trigger: {
    manualOnly: true,
    async manualTrigger(ctx) {
      const rows = datasetReader?.(ctx.workflow.id) ?? [];
      const [first] = rows;
      return [first ? rowItem(first, 0) : { json: { input: "", expected: "" } }];
    },
  },
};

function text(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Edit distance with two rows of memory; strings are cut to 5 000 characters. */
export function similarity(left: string, right: string): number {
  const a = left.slice(0, 5000);
  const b = right.slice(0, 5000);
  if (!a.length && !b.length) return 1;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return 1 - (previous[b.length] ?? 0) / Math.max(a.length, b.length);
}

export function scoreMetric(metric: Record<string, unknown>): number {
  const type = String(metric.type ?? "expression");
  const actual = text(metric.actual).trim();
  const expected = text(metric.expected).trim();
  switch (type) {
    case "exactMatch":
      return actual === expected ? 1 : 0;
    case "contains":
      return expected !== "" && actual.toLowerCase().includes(expected.toLowerCase()) ? 1 : 0;
    case "similarity":
      return Math.round(similarity(actual.toLowerCase(), expected.toLowerCase()) * 1000) / 1000;
    case "regex": {
      const pattern = String(metric.pattern ?? "");
      if (pattern.length > 500) throw new WorkflowError("invalid_parameter", "The pattern is longer than 500 characters");
      try {
        return new RegExp(pattern, String(metric.flags ?? "")).test(actual) ? 1 : 0;
      } catch (error) {
        throw new WorkflowError("invalid_parameter", `The pattern is not valid: ${error instanceof Error ? error.message : error}`);
      }
    }
    default: {
      const value = metric.value;
      if (typeof value === "boolean") return value ? 1 : 0;
      const number = Number(value);
      if (!Number.isFinite(number)) throw new WorkflowError("invalid_parameter", `The metric "${String(metric.name)}" is not a number`);
      return number;
    }
  }
}

export const evaluationNode: NodeType = {
  apiVersion: 1,
  name: "evaluation",
  displayName: "Evaluation",
  description: "Scores an evaluation run, or tells evaluation runs from normal ones",
  icon: "builtin:flask",
  group: ["flow"],
  aliases: ["metrics", "score", "eval", "assert", "is evaluating"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: (params) => (params.operation === "checkIfEvaluating" ? [{ type: "main" }, { type: "main" }] : [{ type: "main" }]),
  outputNames: (params) => (params.operation === "checkIfEvaluating" ? ["evaluation", "normal"] : []),
  properties: [
    {
      name: "operation",
      displayName: "Operation",
      type: "options",
      default: "setMetrics",
      noDataExpression: true,
      options: [
        { name: "Set metrics", value: "setMetrics", description: "Scores this run; the evaluation averages each metric over the rows" },
        { name: "Check if evaluating", value: "checkIfEvaluating", description: "Evaluation runs go to the first output, others to the second" },
      ],
    },
    {
      name: "metrics",
      displayName: "Metrics",
      type: "fixedCollection",
      typeOptions: { multipleValues: true },
      default: { values: [{ name: "correct", type: "contains", actual: "={{ $json.text }}", expected: "={{ $('Evaluation Trigger').item.json.expected }}" }] },
      displayOptions: { show: { operation: ["setMetrics"] } },
      options: [{
        name: "values",
        displayName: "Metric",
        type: "collection",
        default: {},
        options: [
          { name: "name", displayName: "Name", type: "string", default: "" },
          {
            name: "type",
            displayName: "Score",
            type: "options",
            default: "contains",
            options: [
              { name: "Contains the expected text (0 or 1)", value: "contains" },
              { name: "Equals the expected text (0 or 1)", value: "exactMatch" },
              { name: "Text similarity (0 to 1)", value: "similarity" },
              { name: "Matches a pattern (0 or 1)", value: "regex" },
              { name: "A number from an expression", value: "expression" },
            ],
          },
          { name: "actual", displayName: "Actual", type: "string", default: "={{ $json.text }}" },
          { name: "expected", displayName: "Expected", type: "string", default: "" },
          { name: "pattern", displayName: "Pattern", type: "string", default: "" },
          { name: "value", displayName: "Value", type: "string", default: "" },
        ],
      }],
    },
  ],
  async execute(ctx) {
    const input = ctx.getInputData();
    const operation = ctx.getNodeParameter<string>("operation", 0, "setMetrics");
    if (operation === "checkIfEvaluating") {
      const evaluating = ctx.execution.mode === "evaluation";
      const items = input.map((item, index) => ({ ...item, pairedItem: { item: index } }));
      return evaluating ? [items, []] : [[], items];
    }
    return [input.map((item, index) => {
      const raw = ctx.getNodeParameter<{ values?: Record<string, unknown>[] }>("metrics", index, {});
      const metrics: Record<string, number> = {};
      for (const [position, metric] of (raw?.values ?? []).entries()) {
        const name = String(metric.name ?? "").trim() || `metric${position + 1}`;
        metrics[name] = scoreMetric(metric);
      }
      return { json: { ...item.json, metrics }, ...(item.binary ? { binary: item.binary } : {}), pairedItem: { item: index } };
    })];
  },
};
