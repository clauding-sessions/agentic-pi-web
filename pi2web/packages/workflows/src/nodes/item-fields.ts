// Item fields in dot notation ("a.b.c"): read, write and delete them, field lists, and the
// order the data nodes sort values in.
import { WorkflowError } from "../errors.ts";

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

export const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);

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

export function deleteField(json: Record<string, unknown>, path: string): void {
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

export function compare(left: unknown, right: unknown): number {
  if (left === right) return 0;
  if (left === undefined || left === null) return 1;
  if (right === undefined || right === null) return -1;
  if (typeof left === "number" && typeof right === "number") return left - right;
  const leftDate = typeof left === "string" && /^\d{4}-\d\d-\d\d/.test(left) ? Date.parse(left) : NaN;
  const rightDate = typeof right === "string" && /^\d{4}-\d\d-\d\d/.test(right) ? Date.parse(right) : NaN;
  if (Number.isFinite(leftDate) && Number.isFinite(rightDate)) return leftDate - rightDate;
  return String(typeof left === "object" ? JSON.stringify(left) : left).localeCompare(String(typeof right === "object" ? JSON.stringify(right) : right), undefined, { numeric: true });
}
