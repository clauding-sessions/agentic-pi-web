// Aggregate, Split Out and Summarize: items folded into one, one item unfolded into many,
// and grouped totals.
import { WorkflowError } from "../errors.ts";
import type { Item } from "../types.ts";
import { deleteField, fieldList, getField, setField } from "./item-fields.ts";
import { transform } from "./data-node.ts";
import { stableJson } from "./data-dedupe.ts";

export const aggregateNode = transform("aggregate", "Aggregate", "Combines fields of all items into lists in one item", ["group", "combine", "collect", "array"], [
  { name: "aggregate", displayName: "Aggregate", type: "options", default: "individualFields", noDataExpression: true, options: [
    { name: "Individual fields", value: "individualFields" },
    { name: "All item data (into one list)", value: "allItemData" },
  ] },
  {
    name: "fieldsToAggregate",
    displayName: "Fields to aggregate",
    type: "fixedCollection",
    typeOptions: { multipleValues: true },
    default: { fieldToAggregate: [{ fieldToAggregate: "" }] },
    displayOptions: { show: { aggregate: ["individualFields"] } },
    options: [{ name: "fieldToAggregate", displayName: "Field", type: "collection", default: {}, options: [
      { name: "fieldToAggregate", displayName: "Input field", type: "string", default: "" },
      { name: "renameField", displayName: "Rename", type: "boolean", default: false },
      { name: "outputFieldName", displayName: "Output field", type: "string", default: "", displayOptions: { show: { renameField: [true] } } },
    ] }],
  },
  { name: "destinationFieldName", displayName: "Put the list in", type: "string", default: "data", displayOptions: { show: { aggregate: ["allItemData"] } } },
  { name: "options", displayName: "Options", type: "collection", default: {}, options: [
    { name: "mergeLists", displayName: "Merge lists (flatten arrays)", type: "boolean", default: false },
    { name: "keepMissing", displayName: "Keep missing and null values", type: "boolean", default: false },
  ] },
], async (ctx) => {
  const items = ctx.getInputData();
  const paired = items.map((_, index) => ({ item: index }));
  if (!items.length) return [[]];
  if (ctx.getNodeParameter<string>("aggregate", 0, "individualFields") === "allItemData") {
    const field = ctx.getNodeParameter<string>("destinationFieldName", 0, "data") || "data";
    const json: Record<string, unknown> = {};
    setField(json, field, items.map((item) => item.json));
    return [[{ json, pairedItem: paired }]];
  }
  const options = ctx.getNodeParameter<{ mergeLists?: boolean; keepMissing?: boolean }>("options", 0, {}) ?? {};
  const fields = (ctx.getNodeParameter<{ fieldToAggregate?: { fieldToAggregate?: string; renameField?: boolean; outputFieldName?: string }[] }>("fieldsToAggregate", 0, {})?.fieldToAggregate ?? [])
    .flatMap((field) => (field.fieldToAggregate ? [{ ...field, fieldToAggregate: field.fieldToAggregate }] : []));
  if (!fields.length) throw new WorkflowError("invalid_parameter", "Add a field to aggregate");
  const json: Record<string, unknown> = {};
  for (const field of fields) {
    const values: unknown[] = [];
    for (const item of items) {
      const value = getField(item.json, field.fieldToAggregate);
      if ((value === undefined || value === null) && !options.keepMissing) continue;
      if (options.mergeLists && Array.isArray(value)) values.push(...value);
      else values.push(value);
    }
    setField(json, field.renameField && field.outputFieldName ? field.outputFieldName : field.fieldToAggregate, values);
  }
  return [[{ json, pairedItem: paired }]];
}, "builtin:merge");

export const splitOutNode = transform("splitOut", "Split Out", "Turns a list in a field into one item per entry", ["explode", "unwind", "flatten", "each"], [
  { name: "fieldToSplitOut", displayName: "Field to split out", type: "string", default: "", placeholder: "e.g. items (several: a, b)" },
  { name: "include", displayName: "Include", type: "options", default: "noOtherFields", options: [
    { name: "No other fields", value: "noOtherFields" },
    { name: "All other fields", value: "allOtherFields" },
    { name: "Selected other fields", value: "selectedOtherFields" },
  ] },
  { name: "fieldsToInclude", displayName: "Fields to include", type: "string", default: "", displayOptions: { show: { include: ["selectedOtherFields"] } } },
  { name: "options", displayName: "Options", type: "collection", default: {}, options: [
    { name: "destinationFieldName", displayName: "Destination field", type: "string", default: "" },
  ] },
], async (ctx) => {
  const output: Item[] = [];
  ctx.getInputData().forEach((item, itemIndex) => {
    const fields = fieldList(ctx.getNodeParameter<string>("fieldToSplitOut", itemIndex, ""));
    if (!fields.length) throw new WorkflowError("invalid_parameter", "Name the field to split out", { itemIndex });
    const include = ctx.getNodeParameter<string>("include", itemIndex, "noOtherFields");
    const destination = ctx.getNodeParameter<{ destinationFieldName?: string }>("options", itemIndex, {})?.destinationFieldName?.trim();
    const lists = fields.map((field) => {
      const value = getField(item.json, field);
      if (value === undefined) return [];
      if (Array.isArray(value)) return value;
      if (value && typeof value === "object") return Object.entries(value).map(([key, entry]) => ({ key, value: entry }));
      return [value];
    });
    const length = Math.max(0, ...lists.map((list) => list.length));
    for (let index = 0; index < length; index += 1) {
      let json: Record<string, unknown> = {};
      if (include === "allOtherFields") {
        json = structuredClone(item.json);
        for (const field of fields) deleteField(json, field);
      } else if (include === "selectedOtherFields") {
        for (const field of fieldList(ctx.getNodeParameter<string>("fieldsToInclude", itemIndex, ""))) {
          const value = getField(item.json, field);
          if (value !== undefined) setField(json, field, structuredClone(value));
        }
      }
      fields.forEach((field, fieldIndex) => {
        const value = lists[fieldIndex]?.[index];
        const key = fields.length === 1 && destination ? destination : field;
        if (fields.length === 1 && !destination && value && typeof value === "object" && !Array.isArray(value) && include === "noOtherFields") Object.assign(json, structuredClone(value));
        else setField(json, key, structuredClone(value ?? null));
      });
      output.push({ json, ...(item.binary ? { binary: item.binary } : {}), pairedItem: { item: itemIndex } });
    }
  });
  return [output];
}, "builtin:split");

type Aggregation = "count" | "countUnique" | "sum" | "average" | "min" | "max" | "concatenate" | "append";

export const summarizeNode = transform("summarize", "Summarize", "Counts, sums or averages fields, optionally grouped (like a pivot table)", ["pivot", "group by", "count", "sum", "average"], [
  {
    name: "fieldsToSummarize",
    displayName: "Fields to summarize",
    type: "fixedCollection",
    typeOptions: { multipleValues: true },
    default: { values: [{ aggregation: "count", field: "" }] },
    options: [{ name: "values", displayName: "Summary", type: "collection", default: {}, options: [
      { name: "aggregation", displayName: "Aggregation", type: "options", default: "count", options: [
        { name: "Count", value: "count" },
        { name: "Count unique", value: "countUnique" },
        { name: "Sum", value: "sum" },
        { name: "Average", value: "average" },
        { name: "Min", value: "min" },
        { name: "Max", value: "max" },
        { name: "Concatenate", value: "concatenate" },
        { name: "Append (list)", value: "append" },
      ] },
      { name: "field", displayName: "Field", type: "string", default: "" },
      { name: "separator", displayName: "Separator", type: "string", default: ", ", displayOptions: { show: { aggregation: ["concatenate"] } } },
    ] }],
  },
  { name: "fieldsToSplitBy", displayName: "Group by fields", type: "string", default: "", placeholder: "e.g. country, status" },
], async (ctx) => {
  const items = ctx.getInputData();
  const summaries = (ctx.getNodeParameter<{ values?: { aggregation?: Aggregation; field?: string; separator?: string }[] }>("fieldsToSummarize", 0, {})?.values ?? []);
  if (!summaries.length) throw new WorkflowError("invalid_parameter", "Add a summary");
  const groupBy = fieldList(ctx.getNodeParameter<string>("fieldsToSplitBy", 0, ""));
  const groups = new Map<string, { values: unknown[]; indexes: number[] }>();
  items.forEach((item, index) => {
    const values = groupBy.map((field) => getField(item.json, field));
    const key = stableJson(values);
    const group = groups.get(key) ?? { values, indexes: [] };
    groups.set(key, group);
    group.indexes.push(index);
  });
  const output: Item[] = [];
  for (const group of groups.values()) {
    const json: Record<string, unknown> = {};
    groupBy.forEach((field, index) => setField(json, field, group.values[index]));
    for (const summary of summaries) {
      const aggregation = summary.aggregation ?? "count";
      const field = summary.field ?? "";
      const values = group.indexes.map((index) => getField(items[index]?.json ?? {}, field)).filter((value) => value !== undefined && value !== null && value !== "");
      const numbers = values.map(Number).filter(Number.isFinite);
      let result: unknown;
      switch (aggregation) {
        case "count": result = field ? values.length : group.indexes.length; break;
        case "countUnique": result = new Set(values.map(stableJson)).size; break;
        case "sum": result = numbers.reduce((sum, value) => sum + value, 0); break;
        case "average": result = numbers.length ? numbers.reduce((sum, value) => sum + value, 0) / numbers.length : null; break;
        case "min": result = numbers.length ? Math.min(...numbers) : null; break;
        case "max": result = numbers.length ? Math.max(...numbers) : null; break;
        case "concatenate": result = values.map((value) => (typeof value === "object" ? JSON.stringify(value) : String(value))).join(summary.separator ?? ", "); break;
        case "append": result = values; break;
      }
      json[`${aggregation}_${field || "items"}`.replace(/\./g, "_")] = result;
    }
    output.push({ json, pairedItem: group.indexes.map((index) => ({ item: index })) });
  }
  return [output];
}, "builtin:merge");
