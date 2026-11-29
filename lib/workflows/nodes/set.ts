// [agentic-fork] Edit Fields (Set) · core.set (05-core-nodes.md P0).

import { WorkflowError } from "../errors";
import type { NodeType } from "../node-types";
import type { Item } from "../types";

type AssignmentType = "string" | "number" | "boolean" | "array" | "object";

interface Assignment {
  id?: string;
  name: string;
  type: AssignmentType;
  value: unknown;
}

function convert(value: unknown, type: AssignmentType, name: string): unknown {
  switch (type) {
    case "string":
      if (value === null || value === undefined) return "";
      return typeof value === "object" ? JSON.stringify(value) : String(value);
    case "number": {
      if (typeof value === "number") return value;
      if (typeof value === "string" && value.trim() !== "" && !Number.isNaN(Number(value))) return Number(value);
      if (typeof value === "boolean") return value ? 1 : 0;
      break;
    }
    case "boolean": {
      if (typeof value === "boolean") return value;
      if (value === "true" || value === 1 || value === "1") return true;
      if (value === "false" || value === 0 || value === "0") return false;
      break;
    }
    case "array": {
      if (Array.isArray(value)) return value;
      if (typeof value === "string") {
        try {
          const parsed: unknown = JSON.parse(value);
          if (Array.isArray(parsed)) return parsed;
        } catch {
          // fall through
        }
      }
      break;
    }
    case "object": {
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
      if (typeof value === "string") {
        try {
          const parsed: unknown = JSON.parse(value);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
        } catch {
          // fall through
        }
      }
      break;
    }
    default:
      return value;
  }
  throw new WorkflowError("type_conversion_failed", `'${name}' expects a ${type} but got '${typeof value === "object" ? JSON.stringify(value) : String(value)}'`);
}

export function setByPath(target: Record<string, unknown>, path: string, value: unknown, dotNotation: boolean): void {
  if (!dotNotation || !path.includes(".")) {
    target[path] = value;
    return;
  }
  const parts = path.split(".");
  let current = target;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    if (!next || typeof next !== "object" || Array.isArray(next)) current[part] = {};
    current = current[part] as Record<string, unknown>;
  }
  current[parts[parts.length - 1]] = value;
}

function pickFields(json: Record<string, unknown>, include: string, fields: string): Record<string, unknown> {
  if (include === "all") return structuredClone(json);
  const names = fields.split(",").map((field) => field.trim()).filter(Boolean);
  if (include === "selected") {
    return Object.fromEntries(names.filter((name) => name in json).map((name) => [name, structuredClone(json[name])]));
  }
  return Object.fromEntries(Object.entries(json).filter(([key]) => !names.includes(key)).map(([key, value]) => [key, structuredClone(value)]));
}

export const setNode: NodeType = {
  apiVersion: 1,
  name: "set",
  displayName: "Edit Fields (Set)",
  description: "Adds, changes or removes item fields",
  icon: "builtin:pencil",
  group: ["transform"],
  aliases: ["set", "fields", "assign", "map"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  properties: [
    {
      name: "mode",
      displayName: "Mode",
      type: "options",
      default: "manual",
      noDataExpression: true,
      options: [
        { name: "Manual Mapping", value: "manual" },
        { name: "JSON", value: "raw" },
      ],
    },
    {
      name: "assignments",
      displayName: "Fields to Set",
      type: "assignmentCollection",
      default: { assignments: [] },
      displayOptions: { show: { mode: ["manual"] } },
    },
    {
      name: "jsonOutput",
      displayName: "JSON",
      type: "json",
      default: "{\n  \"my_field\": \"value\"\n}",
      typeOptions: { editor: "json", rows: 5 },
      displayOptions: { show: { mode: ["raw"] } },
    },
    {
      name: "includeOtherFields",
      displayName: "Include Other Input Fields",
      type: "boolean",
      default: false,
    },
    {
      name: "include",
      displayName: "Input Fields to Include",
      type: "options",
      default: "all",
      options: [
        { name: "All", value: "all" },
        { name: "Selected", value: "selected" },
        { name: "All Except", value: "except" },
      ],
      displayOptions: { show: { includeOtherFields: [true] } },
    },
    {
      name: "fields",
      displayName: "Fields",
      type: "string",
      default: "",
      placeholder: "field1, field2",
      displayOptions: { show: { includeOtherFields: [true], include: ["selected", "except"] } },
    },
    {
      name: "options",
      displayName: "Options",
      type: "collection",
      default: {},
      options: [
        { name: "dotNotation", displayName: "Support Dot Notation", type: "boolean", default: true },
        { name: "ignoreConversionErrors", displayName: "Ignore Type Conversion Errors", type: "boolean", default: false },
      ],
    },
  ],
  async execute(ctx) {
    const items = ctx.getInputData();
    const output: Item[] = [];
    for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
      const item = items[itemIndex];
      const mode = ctx.getNodeParameter<string>("mode", itemIndex, "manual");
      const includeOther = ctx.getNodeParameter<boolean>("includeOtherFields", itemIndex, false);
      const include = includeOther ? ctx.getNodeParameter<string>("include", itemIndex, "all") : "none";
      const fields = include === "selected" || include === "except" ? ctx.getNodeParameter<string>("fields", itemIndex, "") : "";
      const dotNotation = ctx.getNodeParameter<boolean>("options.dotNotation", itemIndex, true) !== false;
      const ignoreErrors = ctx.getNodeParameter<boolean>("options.ignoreConversionErrors", itemIndex, false) === true;
      const json: Record<string, unknown> = include === "none" ? {} : pickFields(item.json, include, fields);

      if (mode === "raw") {
        const raw = ctx.getNodeParameter<unknown>("jsonOutput", itemIndex, "{}");
        let parsed: unknown = raw;
        if (typeof raw === "string") {
          try {
            parsed = JSON.parse(raw);
          } catch (error) {
            throw new WorkflowError("invalid_parameter", `JSON parameter is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, { itemIndex });
          }
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new WorkflowError("invalid_parameter", "JSON parameter must be an object", { itemIndex });
        }
        Object.assign(json, parsed);
      } else {
        const assignments = ctx.getNodeParameter<{ assignments?: Assignment[] }>("assignments", itemIndex, { assignments: [] })?.assignments ?? [];
        for (const assignment of assignments) {
          const name = String(assignment.name ?? "").trim();
          if (!name) continue;
          let value: unknown = assignment.value;
          try {
            value = convert(value, assignment.type ?? "string", name);
          } catch (error) {
            if (!ignoreErrors) {
              if (error instanceof WorkflowError) error.itemIndex = itemIndex;
              throw error;
            }
          }
          setByPath(json, name, value, dotNotation);
        }
      }
      output.push({
        json,
        ...(include !== "none" && item.binary ? { binary: item.binary } : {}),
        pairedItem: { item: itemIndex },
      });
    }
    return [output];
  },
};
