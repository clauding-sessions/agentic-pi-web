// [agentic-fork] Item views of the NDV (09-ui.md §5): the schema tree and the table columns.

import type { Item } from "../types";

export type ValueKind = "string" | "number" | "boolean" | "null" | "array" | "object" | "undefined";

export function kindOf(value: unknown): ValueKind {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  const type = typeof value;
  if (type === "string" || type === "number" || type === "boolean" || type === "undefined") return type;
  return "object";
}

export interface SchemaField {
  key: string;
  /** Path for an expression, e.g. `address.city` or `tags[0]`. */
  path: string;
  kind: ValueKind;
  sample?: string;
  children?: SchemaField[];
}

function sampleOf(value: unknown): string | undefined {
  if (value === null) return "null";
  if (typeof value === "string") return value.length > 80 ? `${value.slice(0, 80)}…` : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

function isIdentifier(key: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key);
}

export function childPath(parent: string, key: string | number): string {
  if (typeof key === "number") return `${parent}[${key}]`;
  if (isIdentifier(key)) return parent ? `${parent}.${key}` : key;
  return `${parent}[${JSON.stringify(key)}]`;
}

const MAX_DEPTH = 6;

function fieldsOf(values: unknown[], parent: string, depth: number): SchemaField[] {
  const order: string[] = [];
  const byKey = new Map<string, unknown[]>();
  for (const value of values) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    for (const [key, entry] of Object.entries(value)) {
      if (!byKey.has(key)) {
        byKey.set(key, []);
        order.push(key);
      }
      byKey.get(key)!.push(entry);
    }
  }
  return order.map((key) => describe(key, childPath(parent, key), byKey.get(key)!, depth));
}

function describe(key: string, path: string, values: unknown[], depth: number): SchemaField {
  const present = values.filter((value) => value !== undefined);
  const first = present.find((value) => value !== null) ?? present[0];
  const kind = kindOf(first);
  const field: SchemaField = { key, path, kind };
  const sample = sampleOf(first);
  if (sample !== undefined) field.sample = sample;
  if (depth >= MAX_DEPTH) return field;
  if (kind === "object") field.children = fieldsOf(present, path, depth + 1);
  if (kind === "array") {
    const elements = present.flatMap((value) => (Array.isArray(value) ? value : []));
    const firstElement = elements[0];
    if (firstElement && typeof firstElement === "object" && !Array.isArray(firstElement)) {
      field.children = fieldsOf(elements, `${path}[0]`, depth + 1);
    }
  }
  return field;
}

/** The union of fields over all items (n8n's schema view merges items). */
export function schemaOf(items: readonly Item[]): SchemaField[] {
  return fieldsOf(items.map((item) => item.json), "", 0);
}

/** Top-level keys in first-seen order: the table's columns. */
export function tableColumns(items: readonly Item[]): string[] {
  const seen = new Set<string>();
  for (const item of items) for (const key of Object.keys(item.json ?? {})) seen.add(key);
  return [...seen];
}

export function cellText(value: unknown): string {
  if (value === undefined) return "";
  if (value === null) return "null";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}
