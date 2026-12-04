// Expression syntax (03-expressions.md §1, §3, §4): template segments,
// AST checks that reject host-escape constructs, and the extension-method rewrite.

import { parse, type Node as AcornNode } from "acorn";

export type TemplateSegment = { kind: "text"; value: string } | { kind: "code"; code: string; start: number };

export class ExpressionSyntaxError extends Error {
  readonly position?: number;
  constructor(message: string, position?: number) {
    super(message);
    this.name = "ExpressionSyntaxError";
    if (position !== undefined) this.position = position;
  }
}

/** Names that never resolve inside an expression (03 §4). */
const FORBIDDEN_IDENTIFIERS = new Set([
  "eval", "Function", "AsyncFunction", "GeneratorFunction", "process", "require", "module", "exports",
  "globalThis", "global", "window", "self", "Reflect", "Proxy", "WebAssembly", "SharedArrayBuffer", "Atomics",
  "setTimeout", "setInterval", "setImmediate", "queueMicrotask", "importScripts",
]);
const FORBIDDEN_PROPERTIES = new Set([
  "constructor", "__proto__", "prototype", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__",
  "caller", "callee", "arguments",
]);
const INTERNAL_PREFIX = "__";

/** Extension methods (03 §3); the list also feeds autocomplete. */
export const EXTENSION_METHODS: Readonly<Record<"string" | "number" | "array" | "object" | "any", readonly string[]>> = {
  string: [
    "isEmpty", "isNotEmpty", "toNumber", "toDateTime", "toBoolean", "extractEmail", "extractUrl", "extractDomain",
    "removeTags", "toSnakeCase", "toCamelCase", "toTitleCase", "hash", "base64Encode", "base64Decode", "urlEncode",
    "urlDecode", "parseJson", "quote",
  ],
  number: ["round", "floor", "ceil", "isEven", "isOdd", "format", "toBoolean"],
  array: [
    "first", "last", "isEmpty", "isNotEmpty", "pluck", "unique", "sum", "average", "min", "max", "chunk", "compact",
    "difference", "intersection", "union", "randomItem", "smartJoin",
  ],
  object: ["isEmpty", "isNotEmpty", "keys", "values", "hasField", "removeField", "merge", "compact", "toJsonString", "urlEncode"],
  any: [],
};

const EXTENSION_NAMES = new Set(Object.values(EXTENSION_METHODS).flat());

export function isExpression(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("=");
}

/**
 * Splits a template into text and `{{ code }}` segments. The end of a code segment is the
 * first `}}` after which the code parses as an expression, so `{{ {a:{b:1}} }}` works.
 * `\{{` is a literal `{{`.
 */
export function splitTemplate(template: string): TemplateSegment[] {
  const segments: TemplateSegment[] = [];
  let text = "";
  let index = 0;
  while (index < template.length) {
    if (template.startsWith("\\{{", index)) {
      text += "{{";
      index += 3;
      continue;
    }
    if (!template.startsWith("{{", index)) {
      text += template[index];
      index += 1;
      continue;
    }
    const codeStart = index + 2;
    let end = template.indexOf("}}", codeStart);
    let found = -1;
    while (end !== -1) {
      const candidate = template.slice(codeStart, end);
      if (candidate.trim() === "" || parsesAsExpression(candidate)) {
        found = end;
        break;
      }
      end = template.indexOf("}}", end + 1);
    }
    if (found === -1) {
      const firstClose = template.indexOf("}}", codeStart);
      if (firstClose === -1) throw new ExpressionSyntaxError("Unclosed {{", index);
      // Report the parse error of the shortest candidate.
      checkCode(template.slice(codeStart, firstClose));
      throw new ExpressionSyntaxError("Invalid expression", index);
    }
    if (text) segments.push({ kind: "text", value: text });
    text = "";
    segments.push({ kind: "code", code: template.slice(codeStart, found), start: codeStart });
    index = found + 2;
  }
  if (text) segments.push({ kind: "text", value: text });
  return segments;
}

function parsesAsExpression(code: string): boolean {
  try {
    parseCode(code);
    return true;
  } catch {
    return false;
  }
}

function parseCode(code: string): AcornNode {
  const source = `(${code}\n)`;
  const program = parse(source, { ecmaVersion: "latest", sourceType: "script" }) as unknown as AnyNode;
  const body = program.body as AnyNode[];
  const [statement] = body;
  if (body.length !== 1 || statement?.type !== "ExpressionStatement") {
    throw new ExpressionSyntaxError("Expected a single expression");
  }
  return statement.expression as AcornNode;
}

type AnyNode = AcornNode & Record<string, unknown>;

function walk(node: unknown, visit: (node: AnyNode, parent: AnyNode | null) => void, parent: AnyNode | null = null): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit, parent);
    return;
  }
  const current = node as AnyNode;
  if (typeof current.type !== "string") return;
  visit(current, parent);
  for (const [key, value] of Object.entries(current)) {
    if (key === "type" || key === "start" || key === "end" || key === "loc" || key === "range") continue;
    if (value && typeof value === "object") walk(value, visit, current);
  }
}

function propertyName(node: AnyNode): string | undefined {
  const property = node.property as AnyNode | undefined;
  if (!property) return undefined;
  if (!node.computed && property.type === "Identifier") return property.name as string;
  if (property.type === "Literal" && typeof property.value === "string") return property.value;
  if (property.type === "TemplateLiteral" && (property.expressions as unknown[]).length === 0) {
    return ((property.quasis as AnyNode[])[0]?.value as { cooked?: string })?.cooked;
  }
  return undefined;
}

/** Parses one code segment and rejects constructs that could reach the host (03 §4). */
export function checkCode(code: string): AcornNode {
  let ast: AcornNode;
  try {
    ast = parseCode(code);
  } catch (error) {
    if (error instanceof ExpressionSyntaxError) throw error;
    const message = error instanceof Error ? error.message.replace(/\s*\(\d+:\d+\)$/, "") : String(error);
    throw new ExpressionSyntaxError(message);
  }
  walk(ast, (node, parent) => {
    switch (node.type) {
      case "Identifier": {
        const name = node.name as string;
        const isPropertyKey = parent
          && ((parent.type === "MemberExpression" && parent.property === node && !parent.computed)
            || (parent.type === "Property" && parent.key === node && !parent.computed));
        if (isPropertyKey) break;
        if (FORBIDDEN_IDENTIFIERS.has(name)) throw new ExpressionSyntaxError(`"${name}" is not available in expressions`);
        if (name.startsWith(INTERNAL_PREFIX)) throw new ExpressionSyntaxError(`"${name}" is not available in expressions`);
        break;
      }
      case "MemberExpression": {
        const name = propertyName(node);
        if (name !== undefined && FORBIDDEN_PROPERTIES.has(name)) {
          throw new ExpressionSyntaxError(`Access to "${name}" is not allowed in expressions`);
        }
        break;
      }
      case "Property": {
        const key = node.key as AnyNode;
        const name = key?.type === "Identifier" && !node.computed ? key.name as string : key?.type === "Literal" ? String(key.value) : undefined;
        if (name === "__proto__") throw new ExpressionSyntaxError(`"__proto__" is not allowed in expressions`);
        break;
      }
      case "ThisExpression":
        throw new ExpressionSyntaxError(`"this" is not available in expressions`);
      case "ImportExpression":
      case "MetaProperty":
        throw new ExpressionSyntaxError("import is not available in expressions");
      case "WithStatement":
        throw new ExpressionSyntaxError("with is not allowed in expressions");
      case "NewExpression": {
        const callee = node.callee as AnyNode;
        if (callee.type === "Identifier" && FORBIDDEN_IDENTIFIERS.has(callee.name as string)) {
          throw new ExpressionSyntaxError(`"${String(callee.name)}" is not available in expressions`);
        }
        break;
      }
      default:
        break;
    }
  });
  return ast;
}

/**
 * Rewrites `x.method(args)` for extension methods into `__ext(x, "method")(args)`, so no
 * prototype is changed (03 §3). Native methods of the same name still win at runtime.
 */
export function rewriteExtensions(code: string): string {
  const ast = checkCode(code);
  const offset = 1; // parseCode wraps the code in "(".
  const targets: AnyNode[] = [];
  walk(ast, (node) => {
    if (node.type !== "CallExpression" || node.optional) return;
    const callee = node.callee as AnyNode;
    if (callee.type !== "MemberExpression" || callee.computed || callee.optional) return;
    const property = callee.property as AnyNode;
    if (property.type === "Identifier" && EXTENSION_NAMES.has(property.name as string)) targets.push(node);
  });
  if (targets.length === 0) return code;

  const slice = (start: number, end: number) => code.slice(start - offset, end - offset);
  const render = (start: number, end: number): string => {
    let out = "";
    let cursor = start;
    for (const target of targets) {
      if (target.start < cursor || target.end > end) continue;
      // Only top-level targets inside [cursor, end): skip ones nested in an earlier target.
      out += slice(cursor, target.start) + renderTarget(target);
      cursor = target.end;
    }
    return out + slice(cursor, end);
  };
  const renderTarget = (node: AnyNode): string => {
    const callee = node.callee as AnyNode;
    const object = callee.object as AnyNode;
    const name = (callee.property as AnyNode).name as string;
    const args = node.arguments as AnyNode[];
    const firstArg = args[0];
    const lastArg = args.at(-1);
    const argsText = firstArg && lastArg ? render(firstArg.start, lastArg.end) : "";
    return `__ext(${render(object.start, object.end)}, ${JSON.stringify(name)})(${argsText})`;
  };
  targets.sort((left, right) => left.start - right.start || right.end - left.end);
  return render(offset, code.length + offset);
}

/** Syntax check of a whole parameter value; returns the error message or null. */
export function expressionSyntaxError(value: string): string | null {
  if (!isExpression(value)) return null;
  try {
    for (const segment of splitTemplate(value.slice(1))) {
      if (segment.kind === "code" && segment.code.trim()) checkCode(segment.code);
    }
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
