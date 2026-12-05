// Data nodes of P4 (05-core-nodes.md "Daten-Nodes"): Sort, Limit, Aggregate, Split Out,
// Remove Duplicates, Summarize (each in its data-*.ts file) and Rename Keys. Fields take dot
// notation ("a.b.c").

import { WorkflowError } from "../errors.ts";
import type { NodeType } from "../node-types.ts";
import { deleteField, FORBIDDEN, getField, setField } from "./item-fields.ts";
import { transform } from "./data-node.ts";
import { limitNode, sortNode } from "./data-sort.ts";
import { aggregateNode, splitOutNode, summarizeNode } from "./data-aggregate.ts";
import { removeDuplicatesNode } from "./data-dedupe.ts";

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
