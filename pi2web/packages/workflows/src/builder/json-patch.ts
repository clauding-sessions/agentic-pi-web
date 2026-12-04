// JSON Patch (RFC 6902) for `workflow_propose` (10-builder.md §2): add, remove,
// replace, move, copy, test, on a copy of the document. Pointers follow RFC 6901.

export interface PatchOperation {
  op: "add" | "remove" | "replace" | "move" | "copy" | "test";
  path: string;
  from?: string;
  value?: unknown;
}

export class JsonPatchError extends Error {
  readonly index: number;

  constructor(message: string, index: number) {
    super(`Patch operation ${index + 1}: ${message}`);
    this.index = index;
    this.name = "JsonPatchError";
  }
}

function parsePointer(pointer: string, index: number): string[] {
  if (pointer === "") return [];
  if (!pointer.startsWith("/")) throw new JsonPatchError(`"${pointer}" is not a JSON pointer`, index);
  return pointer.slice(1).split("/").map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"));
}

function isContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  return typeof value === "object" && value !== null;
}

function arrayIndex(array: unknown[], token: string, index: number, forAdd: boolean): number {
  if (forAdd && token === "-") return array.length;
  if (!/^(0|[1-9][0-9]*)$/.test(token)) throw new JsonPatchError(`"${token}" is not an array index`, index);
  const position = Number(token);
  if (position > array.length || (!forAdd && position === array.length)) throw new JsonPatchError(`index ${position} is out of range`, index);
  return position;
}

function parentOf(document: unknown, tokens: string[], index: number): { parent: Record<string, unknown> | unknown[]; key: string } {
  let current = document;
  for (const token of tokens.slice(0, -1)) {
    if (!isContainer(current)) throw new JsonPatchError(`path segment "${token}" does not exist`, index);
    current = Array.isArray(current) ? current[arrayIndex(current, token, index, false)] : (Object.hasOwn(current, token) ? current[token] : undefined);
    if (current === undefined) throw new JsonPatchError(`path segment "${token}" does not exist`, index);
  }
  if (!isContainer(current)) throw new JsonPatchError("the target's parent is not an object or array", index);
  return { parent: current, key: tokens[tokens.length - 1] ?? "" };
}

function getValue(document: unknown, pointer: string, index: number): unknown {
  let current = document;
  for (const token of parsePointer(pointer, index)) {
    if (!isContainer(current)) throw new JsonPatchError(`"${pointer}" does not exist`, index);
    current = Array.isArray(current) ? current[arrayIndex(current, token, index, false)] : (Object.hasOwn(current, token) ? current[token] : undefined);
    if (current === undefined) throw new JsonPatchError(`"${pointer}" does not exist`, index);
  }
  return current;
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!isContainer(left) || !isContainer(right) || Array.isArray(left) !== Array.isArray(right)) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key) => Object.hasOwn(right, key) && deepEqual((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function add(document: unknown, pointer: string, value: unknown, index: number): unknown {
  const tokens = parsePointer(pointer, index);
  if (tokens.length === 0) return value;
  const { parent, key } = parentOf(document, tokens, index);
  if (FORBIDDEN_KEYS.has(key)) throw new JsonPatchError(`"${key}" may not be written`, index);
  if (Array.isArray(parent)) parent.splice(arrayIndex(parent, key, index, true), 0, value);
  else parent[key] = value;
  return document;
}

function remove(document: unknown, pointer: string, index: number): unknown {
  const tokens = parsePointer(pointer, index);
  if (tokens.length === 0) throw new JsonPatchError("the whole document cannot be removed", index);
  const { parent, key } = parentOf(document, tokens, index);
  if (Array.isArray(parent)) parent.splice(arrayIndex(parent, key, index, false), 1);
  else {
    if (!Object.hasOwn(parent, key)) throw new JsonPatchError(`"${pointer}" does not exist`, index);
    Reflect.deleteProperty(parent, key);
  }
  return document;
}

export function applyJsonPatch<T>(document: T, operations: readonly PatchOperation[]): T {
  if (!Array.isArray(operations)) throw new JsonPatchError("the patch must be an array", 0);
  let result: unknown = structuredClone(document);
  operations.forEach((operation, index) => {
    if (!operation || typeof operation.path !== "string") throw new JsonPatchError("every operation needs a path", index);
    switch (operation.op) {
      case "add":
        result = add(result, operation.path, structuredClone(operation.value), index);
        break;
      case "remove":
        result = remove(result, operation.path, index);
        break;
      case "replace":
        getValue(result, operation.path, index);
        result = parsePointer(operation.path, index).length === 0
          ? structuredClone(operation.value)
          : add(remove(result, operation.path, index), operation.path, structuredClone(operation.value), index);
        break;
      case "move": {
        if (typeof operation.from !== "string") throw new JsonPatchError("move needs from", index);
        if (operation.path.startsWith(`${operation.from}/`)) throw new JsonPatchError("a value cannot move into itself", index);
        const value = getValue(result, operation.from, index);
        result = add(remove(result, operation.from, index), operation.path, value, index);
        break;
      }
      case "copy": {
        if (typeof operation.from !== "string") throw new JsonPatchError("copy needs from", index);
        result = add(result, operation.path, structuredClone(getValue(result, operation.from, index)), index);
        break;
      }
      case "test":
        if (!deepEqual(getValue(result, operation.path, index), operation.value)) throw new JsonPatchError(`test of "${operation.path}" failed`, index);
        break;
      default:
        throw new JsonPatchError(`unknown op "${String((operation as { op?: unknown }).op)}"`, index);
    }
  });
  return result as T;
}
