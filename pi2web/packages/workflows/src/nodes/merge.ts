// Merge · core.merge (05-core-nodes.md P0). Missing inputs (02 §3.5): append
// emits what it has, chooseBranch emits nothing when its input is missing, combine* treat a
// missing input as an empty list.

import { WorkflowError } from "../errors.ts";
import type { NodeType, PortSpec } from "../node-types.ts";
import type { Item, PairedItem, Params } from "../types.ts";

type Clash = "preferInput1" | "preferInput2" | "addSuffix";

function inputCount(params: Params): number {
  const value = Number(params.numberInputs ?? 2);
  return Number.isInteger(value) && value >= 2 && value <= 10 ? value : 2;
}

function readField(json: Record<string, unknown>, path: string): unknown {
  let current: unknown = json;
  for (const part of path.split(".")) {
    if (!current || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function mergeJson(items: (Item | undefined)[], clash: Clash): Record<string, unknown> {
  const present = items.flatMap((item, index) => (item ? [{ item, index }] : []));
  if (clash === "addSuffix") {
    const keys = new Map<string, number>();
    for (const { item } of present) for (const key of Object.keys(item.json)) keys.set(key, (keys.get(key) ?? 0) + 1);
    const result: Record<string, unknown> = {};
    for (const { item, index } of present) {
      for (const [key, value] of Object.entries(item.json)) {
        result[(keys.get(key) ?? 0) > 1 ? `${key}_${index + 1}` : key] = structuredClone(value);
      }
    }
    return result;
  }
  const ordered = clash === "preferInput1" ? [...present].reverse() : present;
  return Object.assign({}, ...ordered.map(({ item }) => structuredClone(item.json)));
}

function pairs(entries: { item: Item; input: number; index: number }[]): PairedItem[] {
  return entries.map(({ input, index }) => ({ item: index, input }));
}

function equalValues(left: unknown, right: unknown, fuzzy: boolean): boolean {
  if (fuzzy) {
    if (left === null || left === undefined || right === null || right === undefined) return left == right;
    return String(left) === String(right) || JSON.stringify(left) === JSON.stringify(right);
  }
  return JSON.stringify(left) === JSON.stringify(right);
}

export const mergeNode: NodeType = {
  apiVersion: 1,
  name: "merge",
  displayName: "Merge",
  description: "Merges data of multiple inputs once all have data",
  icon: "builtin:merge",
  group: ["flow"],
  aliases: ["join", "combine", "concatenate", "wait"],
  versions: [1],
  defaultVersion: 1,
  inputs: (params) => Array.from({ length: inputCount(params) }, (_, index): PortSpec => ({ type: "main", displayName: `Input ${index + 1}` })),
  outputs: [{ type: "main" }],
  properties: [
    {
      name: "mode",
      displayName: "Mode",
      type: "options",
      default: "append",
      noDataExpression: true,
      options: [
        { name: "Append", value: "append", description: "Outputs items of each input, one after the other" },
        { name: "Combine by Matching Fields", value: "combineByFields" },
        { name: "Combine by Position", value: "combineByPosition" },
        { name: "Combine All Possible Combinations", value: "combineAll" },
        { name: "Choose Branch", value: "chooseBranch" },
      ],
    },
    {
      name: "numberInputs",
      displayName: "Number of Inputs",
      type: "options",
      default: 2,
      noDataExpression: true,
      options: [2, 3, 4, 5, 6, 7, 8, 9, 10].map((value) => ({ name: String(value), value })),
      displayOptions: { show: { mode: ["append", "combineByPosition", "chooseBranch"] } },
    },
    {
      name: "fieldsToMatch",
      displayName: "Fields to Match",
      type: "fixedCollection",
      default: { values: [{ field1: "", field2: "" }] },
      typeOptions: { multipleValues: true },
      options: [
        {
          name: "values",
          displayName: "Values",
          type: "collection",
          default: {},
          options: [
            { name: "field1", displayName: "Input 1 Field", type: "string", default: "" },
            { name: "field2", displayName: "Input 2 Field", type: "string", default: "" },
          ],
        },
      ],
      displayOptions: { show: { mode: ["combineByFields"] } },
    },
    {
      name: "joinMode",
      displayName: "Output Type",
      type: "options",
      default: "keepMatches",
      options: [
        { name: "Keep Matches", value: "keepMatches" },
        { name: "Keep Non-Matches", value: "keepNonMatches" },
        { name: "Keep Everything", value: "keepEverything" },
        { name: "Enrich Input 1", value: "enrichInput1" },
        { name: "Enrich Input 2", value: "enrichInput2" },
      ],
      displayOptions: { show: { mode: ["combineByFields"] } },
    },
    {
      name: "outputDataFrom",
      displayName: "Output Data From",
      type: "options",
      default: "both",
      options: [
        { name: "Both Inputs Merged Together", value: "both" },
        { name: "Input 1", value: "input1" },
        { name: "Input 2", value: "input2" },
      ],
      displayOptions: { show: { mode: ["combineByFields"], joinMode: ["keepMatches"] } },
    },
    {
      name: "chooseBranch",
      displayName: "Output",
      type: "number",
      default: 1,
      description: "Number of the input whose items are output",
      typeOptions: { minValue: 1, maxValue: 10 },
      displayOptions: { show: { mode: ["chooseBranch"] } },
    },
    {
      name: "options",
      displayName: "Options",
      type: "collection",
      default: {},
      options: [
        {
          name: "clashHandling",
          displayName: "Clash Handling",
          type: "options",
          default: "preferInput2",
          options: [
            { name: "Prefer Input 1 Version", value: "preferInput1" },
            { name: "Prefer Input 2 Version", value: "preferInput2" },
            { name: "Add Input Number Suffix", value: "addSuffix" },
          ],
        },
        { name: "fuzzyCompare", displayName: "Fuzzy Compare", type: "boolean", default: false },
        { name: "includeUnpaired", displayName: "Include Any Unpaired Items", type: "boolean", default: false },
      ],
    },
  ],
  async execute(ctx) {
    const mode = ctx.getNodeParameter<string>("mode", 0, "append");
    const count = mode === "append" || mode === "combineByPosition" || mode === "chooseBranch"
      ? inputCount({ numberInputs: ctx.getNodeParameter<number>("numberInputs", 0, 2) })
      : 2;
    const inputs = Array.from({ length: count }, (_, index) => ctx.getInputData(index));
    const [input1 = [], input2 = []] = inputs;
    const clash = ctx.getNodeParameter<Clash>("options.clashHandling", 0, "preferInput2");
    const fuzzy = ctx.getNodeParameter<boolean>("options.fuzzyCompare", 0, false) === true;

    switch (mode) {
      case "append":
        return [inputs.flatMap((items, input) => items.map((item, index) => ({ ...item, pairedItem: { item: index, input } })))];

      case "chooseBranch": {
        const branch = Number(ctx.getNodeParameter<number>("chooseBranch", 0, 1)) - 1;
        if (!Number.isInteger(branch) || branch < 0 || branch >= count) {
          throw new WorkflowError("invalid_parameter", `Output must be between 1 and ${count}`);
        }
        return [(inputs[branch] ?? []).map((item, index) => ({ ...item, pairedItem: { item: index, input: branch } }))];
      }

      case "combineByPosition": {
        const includeUnpaired = ctx.getNodeParameter<boolean>("options.includeUnpaired", 0, false) === true;
        const lengths = inputs.map((items) => items.length);
        const length = includeUnpaired ? Math.max(...lengths) : Math.min(...lengths);
        const output: Item[] = [];
        for (let index = 0; index < length; index += 1) {
          const row = inputs.map((items) => items[index]);
          output.push({
            json: mergeJson(row, clash),
            pairedItem: row.flatMap((item, input) => (item ? [{ item: index, input }] : [])),
          });
        }
        return [output];
      }

      case "combineAll": {
        const output: Item[] = [];
        input1.forEach((left, leftIndex) => {
          input2.forEach((right, rightIndex) => {
            output.push({ json: mergeJson([left, right], clash), pairedItem: [{ item: leftIndex, input: 0 }, { item: rightIndex, input: 1 }] });
          });
        });
        return [output];
      }

      case "combineByFields": {
        const fieldPairs = (ctx.getNodeParameter<{ values?: { field1?: string; field2?: string }[] }>("fieldsToMatch", 0, { values: [] })?.values ?? [])
          .filter((pair) => pair.field1 && pair.field2) as { field1: string; field2: string }[];
        if (fieldPairs.length === 0) throw new WorkflowError("invalid_parameter", "Fields to Match: add at least one pair of fields");
        const joinMode = ctx.getNodeParameter<string>("joinMode", 0, "keepMatches");
        const outputFrom = ctx.getNodeParameter<string>("outputDataFrom", 0, "both");
        const left = input1.map((item, index) => ({ item, input: 0, index }));
        const right = input2.map((item, index) => ({ item, input: 1, index }));
        const matches = (a: Item, b: Item) => fieldPairs.every(({ field1, field2 }) => {
          const valueA = readField(a.json, field1);
          return valueA !== undefined && equalValues(valueA, readField(b.json, field2), fuzzy);
        });
        const matchedRight = new Set<number>();
        const output: Item[] = [];
        const unmatchedLeft: typeof left = [];
        for (const entry of left) {
          const partners = right.filter((candidate) => matches(entry.item, candidate.item));
          if (partners.length === 0) {
            unmatchedLeft.push(entry);
            if (joinMode === "enrichInput1" || joinMode === "keepEverything") {
              output.push({ json: structuredClone(entry.item.json), pairedItem: pairs([entry]) });
            }
            continue;
          }
          for (const partner of partners) {
            matchedRight.add(partner.index);
            if (joinMode === "keepNonMatches") continue;
            if (joinMode === "enrichInput2") continue;
            const json = joinMode === "keepMatches" && outputFrom === "input1"
              ? structuredClone(entry.item.json)
              : joinMode === "keepMatches" && outputFrom === "input2"
                ? structuredClone(partner.item.json)
                : mergeJson([entry.item, partner.item], clash);
            output.push({ json, pairedItem: pairs([entry, partner]) });
          }
        }
        if (joinMode === "enrichInput2") {
          for (const entry of right) {
            const partners = left.filter((candidate) => matches(candidate.item, entry.item));
            if (partners.length === 0) output.push({ json: structuredClone(entry.item.json), pairedItem: pairs([entry]) });
            for (const partner of partners) output.push({ json: mergeJson([partner.item, entry.item], clash), pairedItem: pairs([partner, entry]) });
          }
        }
        const unmatchedRight = right.filter((entry) => !matchedRight.has(entry.index));
        if (joinMode === "keepNonMatches") {
          for (const entry of [...unmatchedLeft, ...unmatchedRight]) output.push({ json: structuredClone(entry.item.json), pairedItem: pairs([entry]) });
        }
        if (joinMode === "keepEverything") {
          for (const entry of unmatchedRight) output.push({ json: structuredClone(entry.item.json), pairedItem: pairs([entry]) });
        }
        return [output];
      }

      default:
        throw new WorkflowError("invalid_parameter", `Unknown mode "${mode}"`);
    }
  },
};
