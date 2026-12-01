// [agentic-fork] Expression autocomplete and drag-mapping (03-expressions.md §5), pure and
// client-safe: roots from §2, fields from the schema of the available data, methods from §3 by
// type, node names after `$('`.

import { childPath, type SchemaField, type ValueKind } from "./data-view";

export interface CompletionOption {
  label: string;
  /** Text that replaces [from, to). */
  apply: string;
  detail?: string;
  /** Caret offset inside `apply` after insertion (default: its end). */
  caret?: number;
}

export interface CompletionResult {
  from: number;
  to: number;
  options: CompletionOption[];
}

export interface CompletionContext {
  /** Schema of the current input items ($json). */
  fields: readonly SchemaField[];
  /** Nodes an expression may reference ($('Name')). */
  nodes: readonly string[];
  /** Schema of a node's output. */
  nodeFields(name: string): readonly SchemaField[];
}

export const ROOT_VARIABLES: readonly { label: string; detail: string; apply?: string }[] = [
  { label: "$json", detail: "Current item's JSON" },
  { label: "$binary", detail: "Current item's binary data" },
  { label: "$input", detail: "Input items: .item, .all(), .first(), .last()" },
  { label: "$('", detail: "Another node's data", apply: "$('" },
  { label: "$node", detail: "Node data by name" },
  { label: "$prevNode", detail: "The node the input came from" },
  { label: "$workflow", detail: "id, name, active" },
  { label: "$execution", detail: "id, mode, customData" },
  { label: "$vars", detail: "Workflow variables" },
  { label: "$env", detail: "Allowed environment variables" },
  { label: "$now", detail: "Now (Luxon DateTime)" },
  { label: "$today", detail: "Today 00:00 (Luxon DateTime)" },
  { label: "$runIndex", detail: "How often this node ran" },
  { label: "$itemIndex", detail: "Index of the current item" },
  { label: "$agent", detail: "Output of the nearest Pi Agent" },
  { label: "$if", detail: "$if(condition, then, else)" },
  { label: "$ifEmpty", detail: "$ifEmpty(value, fallback)" },
  { label: "$jmespath", detail: "$jmespath(object, expression)" },
  { label: "$min", detail: "Smallest number" },
  { label: "$max", detail: "Largest number" },
  { label: "DateTime", detail: "Luxon DateTime" },
];

export const METHODS: Record<"string" | "number" | "array" | "object" | "date", readonly string[]> = {
  string: ["isEmpty()", "isNotEmpty()", "toNumber()", "toDateTime()", "toBoolean()", "extractEmail()", "extractUrl()", "extractDomain()", "removeTags()", "toSnakeCase()", "toCamelCase()", "toTitleCase()", "hash('sha256')", "base64Encode()", "base64Decode()", "urlEncode()", "urlDecode()", "parseJson()", "quote()", "length", "toUpperCase()", "toLowerCase()", "trim()", "includes('')", "split(',')", "replace('', '')", "slice(0)"],
  number: ["round(2)", "floor()", "ceil()", "isEven()", "isOdd()", "format('en')", "toBoolean()", "toFixed(2)"],
  array: ["first()", "last()", "isEmpty()", "isNotEmpty()", "pluck('')", "unique()", "sum()", "average()", "min()", "max()", "chunk(2)", "compact()", "difference([])", "intersection([])", "union([])", "randomItem()", "smartJoin('', '')", "length", "join(', ')", "map(x => x)", "filter(x => x)"],
  object: ["isEmpty()", "isNotEmpty()", "keys()", "values()", "hasField('')", "removeField('')", "merge({})", "compact()", "toJsonString()", "urlEncode()"],
  date: ["format('yyyy-LL-dd')", "plus({ days: 1 })", "minus({ days: 1 })", "startOf('day')", "endOf('day')", "diffTo($now, 'days')", "isBetween($now, $now)", "toISO()"],
};

/** `{{ $json.path }}` for the direct predecessor, `{{ $('Node').item.json.path }}` otherwise (03 §5). */
export function mappingExpression(path: string, node: string | undefined, direct: boolean): string {
  const root = direct || !node ? "$json" : `$('${node.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}').item.json`;
  return `{{ ${path.startsWith("[") ? `${root}${path}` : `${root}.${path}`} }}`;
}

/** The `{{ … }}` segment that holds the caret, if any. */
function segmentAt(text: string, caret: number): { start: number; end: number } | null {
  const open = text.lastIndexOf("{{", caret);
  if (open === -1) return null;
  const closeBefore = text.lastIndexOf("}}", caret - 1);
  if (closeBefore > open) return null;
  const close = text.indexOf("}}", caret);
  return { start: open + 2, end: close === -1 ? text.length : close };
}

function walk(fields: readonly SchemaField[], parts: readonly string[]): readonly SchemaField[] | null {
  let current: readonly SchemaField[] = fields;
  for (const part of parts) {
    const key = part.replace(/\[\d+\]$/, "");
    const field = current.find((entry) => entry.key === key);
    if (!field?.children) return null;
    current = field.children;
  }
  return current;
}

function kindAt(fields: readonly SchemaField[], parts: readonly string[]): ValueKind | null {
  if (parts.length === 0) return "object";
  const parent = walk(fields, parts.slice(0, -1));
  const field = parent?.find((entry) => entry.key === parts[parts.length - 1].replace(/\[\d+\]$/, ""));
  if (!field) return null;
  return /\[\d+\]$/.test(parts[parts.length - 1]) ? null : field.kind;
}

function fieldOptions(fields: readonly SchemaField[], fragment: string): CompletionOption[] {
  return fields
    .filter((field) => field.key.toLowerCase().startsWith(fragment.toLowerCase()))
    .map((field) => ({ label: field.key, apply: /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(field.key) ? field.key : childPath("", field.key), detail: field.kind }));
}

function methodOptions(kind: ValueKind | "date" | null, fragment: string): CompletionOption[] {
  const list = kind === "string" || kind === "number" || kind === "array" || kind === "object" || kind === "date" ? METHODS[kind] : [];
  return list.filter((method) => method.toLowerCase().startsWith(fragment.toLowerCase())).map((method) => {
    const paren = method.indexOf("(");
    const inner = paren !== -1 && method[paren + 1] !== ")" ? paren + 1 : undefined;
    return { label: method, apply: method, detail: "method", ...(inner !== undefined && (method[inner] === "'" ) ? { caret: inner + 1 } : {}) };
  });
}

/** Completions for the caret position of an expression (without the leading "="). */
export function completeExpression(text: string, caret: number, context: CompletionContext): CompletionResult | null {
  const segment = segmentAt(text, caret);
  if (!segment) return null;
  const before = text.slice(segment.start, caret);

  // $('Na  → node names
  const node = /\$\(\s*(['"])([^'"]*)$/.exec(before);
  if (node) {
    const fragment = node[2];
    const quote = node[1];
    const options = context.nodes
      .filter((name) => name.toLowerCase().includes(fragment.toLowerCase()))
      .map((name) => ({ label: name, apply: `${name.replace(/\\/g, "\\\\").replace(new RegExp(quote, "g"), `\\${quote}`)}${quote}).item.json`, detail: "node" }));
    return options.length ? { from: caret - fragment.length, to: caret, options } : null;
  }

  // $('Node').item.json.a.b  /  $json.a.b  → fields, or methods after a known leaf
  const path = /(?:\$\(\s*['"]((?:[^'"\\]|\\.)+)['"]\s*\)\.(?:item|first\(\)|last\(\))\.json|\$json)((?:\.[A-Za-z_$][\w$]*(?:\[\d+\])?)*)\.([A-Za-z_$][\w$]*)?$/.exec(before);
  if (path) {
    const fields = path[1] !== undefined ? context.nodeFields(path[1].replace(/\\(.)/g, "$1")) : context.fields;
    const parts = path[2] ? path[2].slice(1).split(".") : [];
    const fragment = path[3] ?? "";
    const children = walk(fields, parts);
    const fieldList = children ? fieldOptions(children, fragment) : [];
    const kind = kindAt(fields, parts);
    const methods = parts.length && kind && kind !== "object" ? methodOptions(kind, fragment) : kind === "object" && parts.length ? methodOptions("object", fragment) : [];
    const options = [...fieldList, ...methods];
    return options.length ? { from: caret - fragment.length, to: caret, options } : null;
  }

  // $now. / $today.  → DateTime methods
  const date = /\$(?:now|today)\.([A-Za-z]*)$/.exec(before);
  if (date) {
    const options = methodOptions("date", date[1]);
    return options.length ? { from: caret - date[1].length, to: caret, options } : null;
  }

  // $ / $js / DateT  → roots
  const root = /(\$[\w]*|DateT?\w*)$/.exec(before);
  if (root) {
    const fragment = root[1];
    const options = ROOT_VARIABLES
      .filter((entry) => entry.label.toLowerCase().startsWith(fragment.toLowerCase()) && entry.label !== fragment)
      .map((entry) => ({ label: entry.label, apply: entry.apply ?? entry.label, detail: entry.detail }));
    return options.length ? { from: caret - fragment.length, to: caret, options } : null;
  }
  return null;
}

/** Inserts `snippet` at the caret of a stored value; a fixed value becomes an expression. */
export function insertIntoValue(stored: unknown, snippet: string, caret?: number): string {
  const isExpression = typeof stored === "string" && stored.startsWith("=");
  const text = isExpression ? (stored as string).slice(1) : stored === undefined || stored === null ? "" : typeof stored === "string" ? stored : JSON.stringify(stored);
  const at = caret === undefined || caret < 0 || caret > text.length ? text.length : caret;
  return `=${text.slice(0, at)}${snippet}${text.slice(at)}`;
}

export const DRAG_MIME = "application/x-pi-workflow-field";

export interface DraggedField {
  path: string;
  node?: string;
  direct: boolean;
}
