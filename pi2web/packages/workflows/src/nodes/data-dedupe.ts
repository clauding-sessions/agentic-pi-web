// Remove Duplicates: within the input, or against items seen in earlier executions.
import { WorkflowError } from "../errors.ts";
import type { ExecuteContext } from "../node-types.ts";
import type { Item } from "../types.ts";
import { deleteField, fieldList, getField } from "./item-fields.ts";
import { transform } from "./data-node.ts";

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

const HISTORY_LIMIT = 10_000;

export const removeDuplicatesNode = transform("removeDuplicates", "Remove Duplicates", "Drops items that repeat, in this run or across runs", ["dedupe", "unique", "distinct"], [
  { name: "operation", displayName: "Operation", type: "options", default: "removeWithinItems", noDataExpression: true, options: [
    { name: "Within the current items", value: "removeWithinItems" },
    { name: "Seen in earlier executions", value: "removeFromPreviousExecutions" },
  ] },
  { name: "compare", displayName: "Compare", type: "options", default: "allFields", displayOptions: { show: { operation: ["removeWithinItems"] } }, options: [
    { name: "All fields", value: "allFields" },
    { name: "All fields except", value: "allFieldsExcept" },
    { name: "Selected fields", value: "selectedFields" },
  ] },
  { name: "fieldsToExclude", displayName: "Fields to exclude", type: "string", default: "", displayOptions: { show: { operation: ["removeWithinItems"], compare: ["allFieldsExcept"] } } },
  { name: "fieldsToCompare", displayName: "Fields to compare", type: "string", default: "", displayOptions: { show: { operation: ["removeWithinItems"], compare: ["selectedFields"] } } },
  { name: "dedupeValue", displayName: "Value to remember", type: "string", default: "={{ $json.id }}", displayOptions: { show: { operation: ["removeFromPreviousExecutions"] } }, hint: "Kept for the last 10,000 values (only in active, non-manual runs)" },
], async (ctx: ExecuteContext) => {
  const items = ctx.getInputData();
  const output: Item[] = [];
  if (ctx.getNodeParameter<string>("operation", 0, "removeWithinItems") === "removeFromPreviousExecutions") {
    const data = ctx.getStaticData("node") as { seen?: string[] };
    const seen = new Set(data.seen ?? []);
    const added: string[] = [];
    items.forEach((item, itemIndex) => {
      const key = stableJson(ctx.getNodeParameter("dedupeValue", itemIndex, ""));
      if (seen.has(key)) return;
      seen.add(key);
      added.push(key);
      output.push({ ...item, pairedItem: { item: itemIndex } });
    });
    data.seen = [...(data.seen ?? []), ...added].slice(-HISTORY_LIMIT);
    return [output];
  }
  const compareMode = ctx.getNodeParameter<string>("compare", 0, "allFields");
  const keys = new Set<string>();
  items.forEach((item, itemIndex) => {
    let subject: unknown = item.json;
    if (compareMode === "selectedFields") {
      const fields = fieldList(ctx.getNodeParameter<string>("fieldsToCompare", itemIndex, ""));
      if (!fields.length) throw new WorkflowError("invalid_parameter", "Name the fields to compare", { itemIndex });
      subject = fields.map((field) => getField(item.json, field));
    } else if (compareMode === "allFieldsExcept") {
      const copy = structuredClone(item.json);
      for (const field of fieldList(ctx.getNodeParameter<string>("fieldsToExclude", itemIndex, ""))) deleteField(copy, field);
      subject = copy;
    }
    const key = stableJson(subject);
    if (keys.has(key)) return;
    keys.add(key);
    output.push({ ...item, pairedItem: { item: itemIndex } });
  });
  return [output];
}, "builtin:split");
