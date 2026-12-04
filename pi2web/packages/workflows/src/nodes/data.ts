// Data nodes of P4 (05-core-nodes.md "Daten-Nodes"): Sort, Limit, Aggregate, Split Out,
// Remove Duplicates, Summarize, Rename Keys. Fields take dot notation ("a.b.c").

import { runJavaScript } from "../code/js-runner.ts";
import { WorkflowError } from "../errors.ts";
import type { ExecuteContext, NodeProperty, NodeType } from "../node-types.ts";
import type { Item } from "../types.ts";

export function getField(json: unknown, path: string): unknown {
  if (!path) return undefined;
  if (json && typeof json === "object" && path in (json as Record<string, unknown>)) return (json as Record<string, unknown>)[path];
  let current: unknown = json;
  for (const part of path.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);

export function setField(json: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".");
  if (parts.some((part) => FORBIDDEN.has(part))) throw new WorkflowError("invalid_parameter", `"${path}" is not a valid field name`);
  let current: Record<string, unknown> = json;
  for (const part of parts.slice(0, -1)) {
    if (!current[part] || typeof current[part] !== "object" || Array.isArray(current[part])) current[part] = {};
    current = current[part] as Record<string, unknown>;
  }
  current[parts.at(-1) ?? path] = value;
}

function deleteField(json: Record<string, unknown>, path: string): void {
  const parts = path.split(".");
  let current: unknown = json;
  for (const part of parts.slice(0, -1)) {
    if (!current || typeof current !== "object") return;
    current = (current as Record<string, unknown>)[part];
  }
  if (current && typeof current === "object") Reflect.deleteProperty(current, parts.at(-1) ?? path);
}

export function fieldList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).map((entry) => entry.trim()).filter(Boolean);
  return String(value ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
}

function compare(left: unknown, right: unknown): number {
  if (left === right) return 0;
  if (left === undefined || left === null) return 1;
  if (right === undefined || right === null) return -1;
  if (typeof left === "number" && typeof right === "number") return left - right;
  const leftDate = typeof left === "string" && /^\d{4}-\d\d-\d\d/.test(left) ? Date.parse(left) : NaN;
  const rightDate = typeof right === "string" && /^\d{4}-\d\d-\d\d/.test(right) ? Date.parse(right) : NaN;
  if (Number.isFinite(leftDate) && Number.isFinite(rightDate)) return leftDate - rightDate;
  return String(typeof left === "object" ? JSON.stringify(left) : left).localeCompare(String(typeof right === "object" ? JSON.stringify(right) : right), undefined, { numeric: true });
}

const transform = (name: string, displayName: string, description: string, aliases: string[], properties: NodeProperty[], execute: NodeType["execute"], icon = "builtin:pencil"): NodeType => ({
  apiVersion: 1,
  name,
  displayName,
  description,
  icon,
  group: ["transform"],
  aliases,
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  properties,
  ...(execute ? { execute } : {}),
});

// ---- Sort ----------------------------------------------------------------------------------

const SORT_CODE_EXAMPLE = `// a and b are two items; compare their fields in a.json and b.json
const field = "myField";
if (a.json[field] < b.json[field]) return -1;
if (a.json[field] > b.json[field]) return 1;
return 0;`;

/** Sorts with the author's compare function, run in the Code node's JavaScript worker. */
async function sortByCode(items: Item[], code: string, signal: AbortSignal): Promise<Item[]> {
  const source = `const __items = $input.all();
const __compare = (a, b) => {
${code}
};
const __order = __items.map((_, index) => index);
__order.sort((x, y) => { const r = Number(__compare(__items[x], __items[y])); return Number.isFinite(r) ? r : 0; });
return __order;`;
  const { result } = await runJavaScript({
    code: source,
    mode: "runOnceForAllItems",
    items: items.map((item) => ({ json: structuredClone(item.json) })),
    context: { outputs: {}, vars: {}, env: {}, workflow: {}, execution: {} },
    allowModules: [],
  }, 30_000, signal);
  const order = Array.isArray(result) ? result : [];
  const seen = new Set(order);
  if (order.length !== items.length || seen.size !== items.length || order.some((index) => typeof index !== "number" || !items[index])) {
    throw new WorkflowError("code_invalid_return", "The compare function did not sort the items");
  }
  return order.map((index: number) => items[index] as Item);
}

export const sortNode = transform("sort", "Sort", "Sorts items by fields, or shuffles them", ["order", "order by", "shuffle"], [
  { name: "type", displayName: "Type", type: "options", default: "simple", noDataExpression: true, options: [
    { name: "By fields", value: "simple" },
    { name: "Random", value: "random" },
    { name: "Code", value: "code" },
  ] },
  {
    name: "code",
    displayName: "Compare function",
    type: "code",
    default: SORT_CODE_EXAMPLE,
    noDataExpression: true,
    typeOptions: { editor: "javaScript", rows: 10 },
    displayOptions: { show: { type: ["code"] } },
    description: "The body of compare(a, b): a negative number puts a first, a positive one b, 0 keeps the order",
  },
  {
    name: "sortFieldsUi",
    displayName: "Fields to sort by",
    type: "fixedCollection",
    typeOptions: { multipleValues: true },
    default: { sortField: [{ fieldName: "", order: "ascending" }] },
    displayOptions: { show: { type: ["simple"] } },
    options: [{ name: "sortField", displayName: "Field", type: "collection", default: {}, options: [
      { name: "fieldName", displayName: "Field name", type: "string", default: "", placeholder: "e.g. createdAt" },
      { name: "order", displayName: "Order", type: "options", default: "ascending", options: [{ name: "Ascending", value: "ascending" }, { name: "Descending", value: "descending" }] },
    ] }],
  },
], async (ctx) => {
  const items = ctx.getInputData().map((item, index) => ({ ...item, pairedItem: { item: index } }));
  const type = ctx.getNodeParameter<string>("type", 0, "simple");
  if (type === "code") {
    const raw = ctx.node.parameters.code;
    return [await sortByCode(items, typeof raw === "string" ? raw : SORT_CODE_EXAMPLE, ctx.signal)];
  }
  if (type === "random") {
    for (let index = items.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(Math.random() * (index + 1));
      const current = items[index];
      const other = items[swap];
      if (current && other) [items[index], items[swap]] = [other, current];
    }
    return [items];
  }
  const fields = (ctx.getNodeParameter<{ sortField?: { fieldName?: string; order?: string }[] }>("sortFieldsUi", 0, {})?.sortField ?? [])
    .flatMap((field) => (field.fieldName ? [{ ...field, fieldName: field.fieldName }] : []));
  if (!fields.length) throw new WorkflowError("invalid_parameter", "Add a field to sort by");
  items.sort((left, right) => {
    for (const field of fields) {
      const result = compare(getField(left.json, field.fieldName), getField(right.json, field.fieldName));
      if (result !== 0) return field.order === "descending" ? -result : result;
    }
    return 0;
  });
  return [items];
}, "builtin:split");

// ---- Limit ---------------------------------------------------------------------------------

export const limitNode = transform("limit", "Limit", "Keeps only the first or last items", ["first", "last", "top", "take"], [
  { name: "maxItems", displayName: "Max items", type: "number", default: 1, typeOptions: { minValue: 1 } },
  { name: "keep", displayName: "Keep", type: "options", default: "firstItems", options: [{ name: "First items", value: "firstItems" }, { name: "Last items", value: "lastItems" }] },
], async (ctx) => {
  const items = ctx.getInputData().map((item, index) => ({ ...item, pairedItem: { item: index } }));
  const max = Math.max(1, Math.floor(Number(ctx.getNodeParameter<number>("maxItems", 0, 1))) || 1);
  return [ctx.getNodeParameter<string>("keep", 0, "firstItems") === "lastItems" ? items.slice(-max) : items.slice(0, max)];
});

// ---- Aggregate -----------------------------------------------------------------------------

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

// ---- Split Out -----------------------------------------------------------------------------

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

// ---- Remove Duplicates ---------------------------------------------------------------------

function stableJson(value: unknown): string {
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

// ---- Summarize -----------------------------------------------------------------------------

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

// ---- Rename Keys ---------------------------------------------------------------------------

export const renameKeysNode = transform("renameKeys", "Rename Keys", "Renames fields of the items", ["rename", "keys"], [
  {
    name: "keys",
    displayName: "Keys",
    type: "fixedCollection",
    typeOptions: { multipleValues: true },
    default: { key: [{ currentKey: "", newKey: "" }] },
    options: [{ name: "key", displayName: "Key", type: "collection", default: {}, options: [
      { name: "currentKey", displayName: "Current key", type: "string", default: "" },
      { name: "newKey", displayName: "New key", type: "string", default: "" },
    ] }],
  },
  { name: "regex", displayName: "Also rename by pattern", type: "fixedCollection", typeOptions: { multipleValues: true }, default: {}, options: [
    { name: "replacement", displayName: "Pattern", type: "collection", default: {}, options: [
      { name: "searchRegex", displayName: "Regular expression", type: "string", default: "" },
      { name: "replaceRegex", displayName: "Replace with", type: "string", default: "" },
    ] },
  ] },
], async (ctx) => {
  return [ctx.getInputData().map((item, itemIndex) => {
    const json = structuredClone(item.json);
    for (const { currentKey, newKey } of ctx.getNodeParameter<{ key?: { currentKey?: string; newKey?: string }[] }>("keys", itemIndex, {})?.key ?? []) {
      if (!currentKey || !newKey || currentKey === newKey) continue;
      const value = getField(json, currentKey);
      if (value === undefined) continue;
      deleteField(json, currentKey);
      setField(json, newKey, value);
    }
    for (const { searchRegex, replaceRegex } of ctx.getNodeParameter<{ replacement?: { searchRegex?: string; replaceRegex?: string }[] }>("regex", itemIndex, {})?.replacement ?? []) {
      if (!searchRegex) continue;
      let pattern: RegExp;
      try {
        pattern = new RegExp(searchRegex, "g");
      } catch {
        throw new WorkflowError("invalid_parameter", `"${searchRegex}" is not a valid regular expression`, { itemIndex });
      }
      for (const key of Object.keys(json)) {
        const renamed = key.replace(pattern, replaceRegex ?? "");
        if (renamed !== key && !FORBIDDEN.has(renamed)) {
          json[renamed] = json[key];
          Reflect.deleteProperty(json, key);
        }
      }
    }
    return { json, ...(item.binary ? { binary: item.binary } : {}), pairedItem: { item: itemIndex } };
  })];
});

export const DATA_NODES: readonly NodeType[] = [sortNode, limitNode, aggregateNode, splitOutNode, removeDuplicatesNode, summarizeNode, renameKeysNode];
