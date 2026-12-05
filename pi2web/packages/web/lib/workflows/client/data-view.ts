// [agentic-fork] Item views of the NDV (09-ui.md §5): the schema tree and the table columns.

import type { Item } from "../types";
import { entryOf } from "@pi2web/shared/map-entry";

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
  const byKey = new Map<string, unknown[]>();
  for (const value of values) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    for (const [key, entry] of Object.entries(value)) {
      entryOf(byKey, key, () => []).push(entry);
    }
  }
  // A Map keeps its keys in the order they were first set.
  return [...byKey].map(([key, entries]) => describe(key, childPath(parent, key), entries, depth));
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

// ---- NDV data view helpers (P7 round: JSON colours, virtual table, linked items) ------------

export type JsonTokenKind = "key" | "string" | "number" | "boolean" | "null" | "punct";

/** Tokens of pretty-printed JSON for syntax colours; no lookbehind (Safari 16.2). */
export function jsonTokens(text: string): { text: string; kind: JsonTokenKind }[] {
  const tokens: { text: string; kind: JsonTokenKind }[] = [];
  const pattern = /("(?:\\u[0-9a-fA-F]{4}|\\[^u]|[^\\"])*")(\s*:)?|\b(true|false)\b|\bnull\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  let last = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) tokens.push({ text: text.slice(last, match.index), kind: "punct" });
    if (match[1] !== undefined) {
      tokens.push({ text: match[1], kind: match[2] ? "key" : "string" });
      if (match[2]) tokens.push({ text: match[2], kind: "punct" });
    } else if (match[3] !== undefined) {
      tokens.push({ text: match[0], kind: "boolean" });
    } else if (match[0] === "null") {
      tokens.push({ text: match[0], kind: "null" });
    } else {
      tokens.push({ text: match[0], kind: "number" });
    }
    last = pattern.lastIndex;
  }
  if (last < text.length) tokens.push({ text: text.slice(last), kind: "punct" });
  return tokens;
}

/** Rows of a virtual list to render for a scroll position: [start, end), with overscan. */
export function visibleRange(scrollTop: number, viewport: number, rowHeight: number, total: number, overscan = 10): [number, number] {
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const last = Math.min(total, Math.ceil((scrollTop + Math.max(viewport, rowHeight)) / rowHeight) + overscan);
  return [first, Math.max(first, last)];
}

/** The input items an output item came from (its pairedItem, input 0). */
export function pairedIndexes(item: { pairedItem?: unknown }): number[] {
  const list = Array.isArray(item.pairedItem) ? item.pairedItem : item.pairedItem === undefined ? [] : [item.pairedItem];
  return list
    .map((entry) => (typeof entry === "number" ? { item: entry } : entry as { item?: unknown; input?: unknown }))
    .filter((entry) => typeof entry?.item === "number" && (entry.input === undefined || entry.input === 0))
    .map((entry) => entry.item as number);
}

export interface HoveredItem {
  side: "input" | "output";
  index: number;
  /** For an output item: the input items it came from. */
  paired: number[];
}

/** Whether a row of `side` is linked to the hovered item on the other side (or is it). */
export function isLinkedRow(side: "input" | "output", index: number, item: { pairedItem?: unknown }, hovered: HoveredItem | null): boolean {
  if (!hovered) return false;
  if (hovered.side === side) return hovered.index === index;
  if (side === "input") return hovered.paired.includes(index);
  return pairedIndexes(item).includes(hovered.index);
}
