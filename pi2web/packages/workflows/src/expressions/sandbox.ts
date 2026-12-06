// Host side of the expression sandbox (03-expressions.md §4). One context per
// execution; every expression is compiled once into a sandbox-realm function and called with
// a timeout. Data crosses the boundary only as JSON strings.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import jmespath from "jmespath";
import vm from "node:vm";
import { WorkflowError } from "../errors.ts";
import type { Item, Params } from "../types.ts";
import { checkCode, ExpressionSyntaxError, rewriteExtensions, splitTemplate } from "./parse.ts";
import { SANDBOX_BOOTSTRAP } from "./sandbox-source.ts";

export interface ExpressionStatics {
  timezone: string;
  workflow: { id: string; name: string; active: boolean };
  execution: { id: string; mode: string; resumeUrl?: string; resumeFormUrl?: string };
  vars: Record<string, string>;
  env: Record<string, string>;
}

/** What an expression may read; bound to one node, item and run per evaluation. */
export interface ExpressionDataSource {
  currentItem(): Item | undefined;
  inputItems(inputIndex: number): Item[];
  nodeItems(node: string, branch?: number, runIndex?: number): Item[] | undefined;
  pairedItem(node: string, itemIndex?: number): Item | undefined;
  isExecuted(node: string): boolean;
  params(node?: string): Params;
  nodeContext(node: string): Record<string, unknown>;
  prevNode(): { name: string; outputIndex: number; runIndex: number } | undefined;
  agent(): unknown;
  customDataGet(key?: string): unknown;
  customDataSet(key: string, value: string): void;
}

export interface EvaluationInfo {
  itemIndex: number;
  runIndex: number;
  nodeVersion: number;
}

const DEFAULT_TIMEOUT_MS = 1000;
const CACHE_LIMIT = 5000;
const HASH_ALGORITHMS = new Set(["md5", "sha1", "sha256", "sha384", "sha512", "sha3-256", "sha3-512"]);

let luxonScript: vm.Script | null | undefined;

/** Luxon's global build, compiled once and run inside every sandbox (no host DateTime). */
function getLuxonScript(): vm.Script | null {
  if (luxonScript !== undefined) return luxonScript;
  luxonScript = null;
  const candidates: string[] = [];
  try {
    const requireFromCwd = createRequire(join(process.cwd(), "package.json"));
    candidates.push(join(dirname(requireFromCwd.resolve("luxon/package.json")), "build", "global", "luxon.js"));
  } catch {
    // fall through
  }
  candidates.push(join(process.cwd(), "node_modules", "luxon", "build", "global", "luxon.js"));
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      luxonScript = new vm.Script(`${readFileSync(file, "utf8")}\n;globalThis.luxon = luxon;`, { filename: "luxon.js" });
      break;
    } catch (error) {
      console.warn("[pi2web:workflow] could not load luxon for expressions:", error instanceof Error ? error.message : error);
    }
  }
  return luxonScript;
}

interface SandboxApi {
  variables: string[];
  define(id: number, fn: unknown, paramsJson: string): void;
}

function freeVariables(code: string, known: ReadonlySet<string>): string[] {
  // A cheap, safe over-approximation: every known name that appears as a word.
  const used: string[] = [];
  for (const name of known) {
    const pattern = new RegExp(`(^|[^A-Za-z0-9_$.])${name.replace(/\$/g, "\\$")}(?![A-Za-z0-9_$])`);
    if (pattern.test(code)) used.push(name);
  }
  return used;
}

function messageOf(error: unknown): { message: string; code?: string } {
  if (error && typeof error === "object") {
    const record = error as { message?: unknown; code?: unknown };
    return {
      message: typeof record.message === "string" ? record.message : String(error),
      ...(typeof record.code === "string" ? { code: record.code } : {}),
    };
  }
  return { message: String(error) };
}

export class ExpressionSandbox {
  private readonly context: vm.Context;
  private readonly global: Record<string, unknown>;
  private readonly api: SandboxApi;
  private readonly known: ReadonlySet<string>;
  private readonly compiled = new Map<string, { id: number }>();
  private readonly runScript = new vm.Script("__api.run(__req)", { filename: "expression" });
  private readonly timeoutMs: number;
  private nextId = 1;
  private source: ExpressionDataSource | null = null;

  constructor(statics: ExpressionStatics, options: { timeoutMs?: number } = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.global = Object.create(null) as Record<string, unknown>;
    this.context = vm.createContext(this.global, {
      name: `workflow-expressions:${statics.execution.id}`,
      codeGeneration: { strings: false, wasm: false },
    });
    getLuxonScript()?.runInContext(this.context);
    const staticsJson = JSON.stringify({ v: statics });
    const bridge = (op: string, argJson: string): string => {
      try {
        if (op === "statics") return staticsJson;
        return JSON.stringify({ v: this.dispatch(op, JSON.parse(argJson)) });
      } catch (error) {
        return JSON.stringify({ e: messageOf(error) });
      }
    };
    this.global.__bridge = bridge;
    vm.runInContext(`var __api = (${SANDBOX_BOOTSTRAP})(__bridge); delete globalThis.__bridge;`, this.context, {
      filename: "expression-bootstrap",
    });
    this.api = this.global.__api as SandboxApi;
    this.known = new Set(this.api.variables);
  }

  private dispatch(op: string, arg: Record<string, unknown> | null): unknown {
    const source = this.source;
    if (!source) throw new Error("No data available");
    const node = typeof arg?.node === "string" ? arg.node : undefined;
    const named = node ?? "";
    switch (op) {
      case "currentItem":
        return source.currentItem();
      case "inputItems":
        return source.inputItems(typeof arg?.input === "number" ? arg.input : 0);
      case "nodeItems":
        return source.nodeItems(named, typeof arg?.branch === "number" ? arg.branch : undefined, typeof arg?.runIndex === "number" ? arg.runIndex : undefined);
      case "pairedItem":
        return source.pairedItem(named, typeof arg?.itemIndex === "number" ? arg.itemIndex : undefined);
      case "isExecuted":
        return source.isExecuted(named);
      case "params":
        return source.params(node);
      case "nodeContext":
        return source.nodeContext(named);
      case "prevNode":
        return source.prevNode();
      case "agent":
        return source.agent();
      case "customDataGet":
        return source.customDataGet(typeof arg?.key === "string" ? arg.key : undefined);
      case "customDataSet":
        source.customDataSet(String(arg?.key), String(arg?.value));
        return null;
      case "hash": {
        const alg = String(arg?.alg ?? "md5").toLowerCase();
        if (!HASH_ALGORITHMS.has(alg)) throw new Error(`Unsupported hash algorithm: ${alg}`);
        return createHash(alg).update(String(arg?.text ?? "")).digest("hex");
      }
      case "jmespath":
        return jmespath.search(arg?.data ?? null, String(arg?.expr ?? ""));
      case "base64":
        return arg?.decode
          ? Buffer.from(String(arg?.text ?? ""), "base64").toString("utf8")
          : Buffer.from(String(arg?.text ?? ""), "utf8").toString("base64");
      default:
        throw new Error(`Unknown operation ${op}`);
    }
  }

  private compile(code: string): number {
    const cached = this.compiled.get(code);
    if (cached) {
      // Refresh LRU position.
      this.compiled.delete(code);
      this.compiled.set(code, cached);
      return cached.id;
    }
    checkCode(code);
    const rewritten = rewriteExtensions(code);
    const params = freeVariables(rewritten, this.known);
    const id = this.nextId++;
    const fn = vm.runInContext(`(function (${params.join(", ")}) { "use strict"; return (${rewritten}\n); })`, this.context, {
      filename: "expression",
      timeout: this.timeoutMs,
    });
    this.api.define(id, fn, JSON.stringify(params));
    this.compiled.set(code, { id });
    if (this.compiled.size > CACHE_LIMIT) {
      const oldest = this.compiled.keys().next().value;
      if (oldest !== undefined) this.compiled.delete(oldest);
    }
    return id;
  }

  /** Evaluates one `{{ code }}` body. */
  evaluateCode(code: string, source: ExpressionDataSource, info: EvaluationInfo): unknown {
    let id: number;
    try {
      id = this.compile(code);
    } catch (error) {
      throw new WorkflowError("expression_error", error instanceof ExpressionSyntaxError ? `Syntax error: ${error.message}` : messageOf(error).message);
    }
    const previous = this.source;
    this.source = source;
    try {
      this.global.__req = JSON.stringify({ id, ...info });
      const out = this.runScript.runInContext(this.context, { timeout: this.timeoutMs }) as string;
      return (JSON.parse(out) as { v?: unknown }).v;
    } catch (error) {
      const { message, code: errorCode } = messageOf(error);
      if (errorCode === "ERR_SCRIPT_EXECUTION_TIMEOUT") {
        throw new WorkflowError("expression_error", `Expression timed out after ${this.timeoutMs} ms`);
      }
      if (errorCode && errorCode !== "expression_error") throw new WorkflowError(errorCode, message);
      throw new WorkflowError("expression_error", message);
    } finally {
      this.source = previous;
      delete this.global.__req;
    }
  }

  /**
   * Evaluates a parameter value that starts with "=". A template that is exactly one
   * `{{ … }}` keeps the value's type; otherwise segments are joined as text (03 §1).
   */
  evaluate(expression: string, source: ExpressionDataSource, info: EvaluationInfo): unknown {
    const template = expression.startsWith("=") ? expression.slice(1) : expression;
    let segments;
    try {
      segments = splitTemplate(template);
    } catch (error) {
      throw new WorkflowError("expression_error", `Syntax error: ${messageOf(error).message}`);
    }
    const [only] = segments;
    if (segments.length === 1 && only?.kind === "code") {
      return only.code.trim() ? this.evaluateCode(only.code, source, info) : undefined;
    }
    let text = "";
    for (const segment of segments) {
      if (segment.kind === "text") {
        text += segment.value;
        continue;
      }
      if (!segment.code.trim()) continue;
      text += stringifySegment(this.evaluateCode(segment.code, source, info));
    }
    return text;
  }
}

export function stringifySegment(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
