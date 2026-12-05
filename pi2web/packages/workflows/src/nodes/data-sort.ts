// Sort (by fields, randomly or with the author's compare code) and Limit.
import { runJavaScript } from "../code/js-runner.ts";
import { WorkflowError } from "../errors.ts";
import type { Item } from "../types.ts";
import { compare, getField } from "./item-fields.ts";
import { transform } from "./data-node.ts";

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

export const limitNode = transform("limit", "Limit", "Keeps only the first or last items", ["first", "last", "top", "take"], [
  { name: "maxItems", displayName: "Max items", type: "number", default: 1, typeOptions: { minValue: 1 } },
  { name: "keep", displayName: "Keep", type: "options", default: "firstItems", options: [{ name: "First items", value: "firstItems" }, { name: "Last items", value: "lastItems" }] },
], async (ctx) => {
  const items = ctx.getInputData().map((item, index) => ({ ...item, pairedItem: { item: index } }));
  const max = Math.max(1, Math.floor(Number(ctx.getNodeParameter<number>("maxItems", 0, 1))) || 1);
  return [ctx.getNodeParameter<string>("keep", 0, "firstItems") === "lastItems" ? items.slice(-max) : items.slice(0, max)];
});
