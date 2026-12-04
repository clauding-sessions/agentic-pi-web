// Condition groups shared by If, Filter and Switch (05-core-nodes.md "Gemeinsame Bausteine").
// The parameter shape follows n8n's filter type, so conditions copy over between both tools.

import { DateTime } from "luxon";
import { WorkflowError } from "../errors.ts";

export type ConditionType = "string" | "number" | "boolean" | "dateTime" | "array" | "object";

export interface Condition {
  id?: string;
  leftValue: unknown;
  rightValue?: unknown;
  operator: { type: ConditionType; operation: string; singleValue?: boolean };
}

export interface ConditionGroup {
  conditions: Condition[];
  combinator: "and" | "or";
  options?: { caseSensitive?: boolean; typeValidation?: "strict" | "loose" };
}

export const EMPTY_CONDITION_GROUP: ConditionGroup = {
  conditions: [],
  combinator: "and",
  options: { caseSensitive: true, typeValidation: "strict" },
};

export const OPERATIONS: Record<ConditionType, readonly string[]> = {
  string: ["exists", "notExists", "isEmpty", "isNotEmpty", "equals", "notEquals", "contains", "notContains", "startsWith", "notStartsWith", "endsWith", "notEndsWith", "regex", "notRegex"],
  number: ["exists", "notExists", "equals", "notEquals", "gt", "lt", "gte", "lte"],
  boolean: ["exists", "notExists", "true", "false", "equals", "notEquals"],
  dateTime: ["exists", "notExists", "equals", "notEquals", "after", "before", "afterOrEquals", "beforeOrEquals"],
  array: ["exists", "notExists", "isEmpty", "isNotEmpty", "contains", "notContains", "lengthEquals", "lengthNotEquals", "lengthGt", "lengthLt", "lengthGte", "lengthLte"],
  object: ["exists", "notExists", "isEmpty", "isNotEmpty"],
};

function conversionError(type: ConditionType, value: unknown, side: string): WorkflowError {
  return new WorkflowError(
    "invalid_parameter",
    `Wrong type: '${typeof value === "object" ? JSON.stringify(value) : String(value)}' is not a ${type} (${side} value)`,
    { description: "Try changing the type of comparison, or enable \"loose type validation\"." },
  );
}

function toNumber(value: unknown, loose: boolean, side: string): number {
  if (typeof value === "number") return value;
  if (loose && (typeof value === "string" || typeof value === "boolean")) {
    const number = Number(value);
    if (typeof value === "boolean" || (value.trim() !== "" && !Number.isNaN(number))) return number;
  }
  throw conversionError("number", value, side);
}

function toBoolean(value: unknown, loose: boolean, side: string): boolean {
  if (typeof value === "boolean") return value;
  if (loose) {
    if (typeof value === "number") return value !== 0;
    if (typeof value === "string") {
      const text = value.trim().toLowerCase();
      if (text === "true" || text === "1") return true;
      if (text === "false" || text === "0" || text === "") return false;
    }
  }
  throw conversionError("boolean", value, side);
}

function toDateTime(value: unknown, loose: boolean, side: string): number {
  if (typeof value === "string") {
    const parsed = DateTime.fromISO(value);
    if (parsed.isValid) return parsed.toMillis();
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.getTime();
  if (loose && typeof value === "number") return value;
  throw conversionError("dateTime", value, side);
}

function toText(value: unknown, loose: boolean, side: string): string {
  if (typeof value === "string") return value;
  if (loose && (typeof value === "number" || typeof value === "boolean")) return String(value);
  throw conversionError("string", value, side);
}

function toArray(value: unknown, loose: boolean, side: string): unknown[] {
  if (Array.isArray(value)) return value;
  if (loose && typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // fall through
    }
  }
  throw conversionError("array", value, side);
}

const exists = (value: unknown) => value !== undefined && value !== null && !(typeof value === "number" && Number.isNaN(value));

export function evaluateCondition(condition: Condition, options: ConditionGroup["options"] = {}): boolean {
  const { type, operation } = condition.operator;
  const loose = options.typeValidation === "loose";
  const caseSensitive = options.caseSensitive !== false;
  const left = condition.leftValue;
  const right = condition.rightValue;
  if (operation === "exists") return exists(left);
  if (operation === "notExists") return !exists(left);
  // An absent value on a typed comparison is false, not a type error (n8n).
  if (!exists(left) && !["isEmpty", "isNotEmpty", "false"].includes(operation)) return false;

  switch (type) {
    case "string": {
      if (operation === "isEmpty") return !exists(left) || left === "";
      if (operation === "isNotEmpty") return exists(left) && left !== "";
      const fold = (text: string) => (caseSensitive ? text : text.toLowerCase());
      const l = fold(toText(left, loose, "left"));
      if (operation === "regex" || operation === "notRegex") {
        const source = toText(right ?? "", true, "right");
        const match = /^\/([\s\S]+)\/([a-z]*)$/.exec(source);
        const regex = match ? new RegExp(match[1] ?? "", (match[2] ?? "") + (caseSensitive ? "" : "i")) : new RegExp(source, caseSensitive ? "" : "i");
        const result = regex.test(toText(left, loose, "left"));
        return operation === "regex" ? result : !result;
      }
      const r = fold(toText(right ?? "", loose, "right"));
      switch (operation) {
        case "equals": return l === r;
        case "notEquals": return l !== r;
        case "contains": return l.includes(r);
        case "notContains": return !l.includes(r);
        case "startsWith": return l.startsWith(r);
        case "notStartsWith": return !l.startsWith(r);
        case "endsWith": return l.endsWith(r);
        case "notEndsWith": return !l.endsWith(r);
        default: break;
      }
      break;
    }
    case "number": {
      const l = toNumber(left, loose, "left");
      const r = toNumber(right, loose, "right");
      switch (operation) {
        case "equals": return l === r;
        case "notEquals": return l !== r;
        case "gt": return l > r;
        case "lt": return l < r;
        case "gte": return l >= r;
        case "lte": return l <= r;
        default: break;
      }
      break;
    }
    case "boolean": {
      if (operation === "true") return exists(left) && toBoolean(left, loose, "left") === true;
      if (operation === "false") return exists(left) && toBoolean(left, loose, "left") === false;
      const l = toBoolean(left, loose, "left");
      const r = toBoolean(right, loose, "right");
      if (operation === "equals") return l === r;
      if (operation === "notEquals") return l !== r;
      break;
    }
    case "dateTime": {
      const l = toDateTime(left, loose, "left");
      const r = toDateTime(right, loose, "right");
      switch (operation) {
        case "equals": return l === r;
        case "notEquals": return l !== r;
        case "after": return l > r;
        case "before": return l < r;
        case "afterOrEquals": return l >= r;
        case "beforeOrEquals": return l <= r;
        default: break;
      }
      break;
    }
    case "array": {
      if (operation === "isEmpty") return !exists(left) || toArray(left, loose, "left").length === 0;
      if (operation === "isNotEmpty") return exists(left) && toArray(left, loose, "left").length > 0;
      const l = toArray(left, loose, "left");
      if (operation === "contains" || operation === "notContains") {
        const found = l.some((entry) => JSON.stringify(entry) === JSON.stringify(right)
          || (!caseSensitive && typeof entry === "string" && typeof right === "string" && entry.toLowerCase() === right.toLowerCase()));
        return operation === "contains" ? found : !found;
      }
      const length = toNumber(right, loose, "right");
      switch (operation) {
        case "lengthEquals": return l.length === length;
        case "lengthNotEquals": return l.length !== length;
        case "lengthGt": return l.length > length;
        case "lengthLt": return l.length < length;
        case "lengthGte": return l.length >= length;
        case "lengthLte": return l.length <= length;
        default: break;
      }
      break;
    }
    case "object": {
      const isObject = typeof left === "object" && left !== null && !Array.isArray(left);
      if (!isObject && !loose && exists(left)) throw conversionError("object", left, "left");
      const empty = !exists(left) || (isObject && Object.keys(left as object).length === 0);
      if (operation === "isEmpty") return empty;
      if (operation === "isNotEmpty") return !empty;
      break;
    }
    default:
      break;
  }
  throw new WorkflowError("invalid_parameter", `Unknown operation "${operation}" for type "${type}"`);
}

export function evaluateConditionGroup(group: ConditionGroup | undefined): boolean {
  const conditions = group?.conditions ?? [];
  if (conditions.length === 0) return true;
  const options = group?.options ?? {};
  return group?.combinator === "or"
    ? conditions.some((condition) => evaluateCondition(condition, options))
    : conditions.every((condition) => evaluateCondition(condition, options));
}
