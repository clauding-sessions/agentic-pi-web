// The server's side of the contexts a plugin's code sees (T9.5/3): while a
// call into the plugin process runs, its real context waits here under a
// number (scope), and the plugin process's calls back reach it. Each call
// back is checked; a scope that ended answers nothing.
import { z } from "zod";
import { WorkflowError } from "../../errors.ts";
import type { HttpRequestOptions } from "../../node-helper-types.ts";
import type { ExecuteContext, SubWorkflowRequest } from "../../node-types.ts";
import type { EmitOptions, TriggerContext, WebhookContext, WebhookResponse } from "../../trigger-node-types.ts";
import type { ConnectionType, Item, NodeError, NodeProgressEvent, Usage } from "../../types.ts";
import { CALLBACK, type Report } from "./plugin-wire.ts";
import type { RpcEndpoint } from "./rpc-endpoint.ts";

type ManualContext = { getNodeParameter<T>(name: string, fallback?: T): T; logger: ExecuteContext["logger"] };
export type Scope =
  | { kind: "execute"; ctx: ExecuteContext }
  | { kind: "trigger"; ctx: TriggerContext }
  | { kind: "manual"; ctx: ManualContext }
  | { kind: "webhook"; ctx: WebhookContext }
  | { kind: "credential"; http(options: HttpRequestOptions): Promise<unknown> };

const Ref = z.object({ scope: z.number().int() });
const Name = Ref.extend({ name: z.string().max(4096) });
const ItemParam = Name.extend({ itemIndex: z.number().int().min(0) });
const Expression = Ref.extend({ expression: z.string(), itemIndex: z.number().int().min(0) });
const SubParam = ItemParam.extend({ type: z.string(), index: z.number().int().min(0) });
const SubNodes = Ref.extend({ type: z.string() });
const Which = Ref.extend({ which: z.enum(["global", "node"]) });
const Http = Ref.extend({ options: z.record(z.string(), z.unknown()) });
const Binary = Ref.extend({ itemIndex: z.number().int().min(0), property: z.string(), inputIndex: z.number().int().min(0).optional() });
const PrepareBinary = Ref.extend({ data: z.instanceof(Uint8Array), fileName: z.string().optional(), mimeType: z.string().optional() });
const Emit = Ref.extend({ items: z.array(z.object({ json: z.record(z.string(), z.unknown()) }).loose()), options: z.record(z.string(), z.unknown()).optional() });
const Schedule = Ref.extend({ at: z.iso.datetime(), callback: z.number().int() });
const Data = Ref.extend({ data: z.record(z.string(), z.unknown()) });

export class ServerScopes {
  readonly #scopes = new Map<number, Scope>();
  #next = 1;

  open(scope: Scope): number {
    const id = this.#next++;
    this.#scopes.set(id, scope);
    return id;
  }

  close(id: number): void {
    this.#scopes.delete(id);
  }

  /** Answers the plugin process's calls back on `rpc`. */
  install(rpc: RpcEndpoint): void {
    const execute = (params: unknown) => this.#execute(Ref.parse(params).scope);
    rpc.handleSync(CALLBACK.param, (params) => {
      const { scope, name, itemIndex } = ItemParam.parse(params);
      return this.#execute(scope).getNodeParameter(name, itemIndex);
    });
    rpc.handleSync(CALLBACK.evaluate, (params) => {
      const { scope, expression, itemIndex } = Expression.parse(params);
      return this.#execute(scope).evaluateExpression(expression, itemIndex);
    });
    rpc.handleSync(CALLBACK.subNodes, (params) => {
      const { scope, type } = SubNodes.parse(params);
      return this.#execute(scope).getSubNodes(type as ConnectionType).map((handle) => handle.node);
    });
    rpc.handleSync(CALLBACK.subParam, (params) => {
      const { scope, type, index, name, itemIndex } = SubParam.parse(params);
      return this.#execute(scope).getSubNodes(type as ConnectionType)[index]?.getParameter(name, itemIndex);
    });
    rpc.handleSync(CALLBACK.staticData, (params) => {
      const { scope, which } = Which.parse(params);
      return this.#execute(scope).getStaticData(which);
    });
    rpc.handleSync(CALLBACK.nodeContext, (params) => execute(params).getNodeContext());
    rpc.handleSync(CALLBACK.nodeOutputs, (params) => execute(params).getNodeOutputs());
    rpc.handleSync(CALLBACK.webhookResponse, (params) => {
      const { response } = Ref.extend({ response: z.object({ status: z.number().int(), headers: z.record(z.string(), z.string()).optional(), body: z.unknown().optional() }) }).parse(params);
      return execute(params).sendWebhookResponse(response as WebhookResponse);
    });
    rpc.handle(CALLBACK.cwdAllowed, async (params) => {
      const { scope, cwd } = Ref.extend({ cwd: z.string() }).parse(params);
      await this.#execute(scope).assertCwdAllowed(cwd);
    });
    rpc.handle(CALLBACK.executeWorkflow, async (params) => {
      const { request } = Ref.extend({ request: z.record(z.string(), z.unknown()) }).parse(params);
      return execute(params).executeWorkflow(request as unknown as SubWorkflowRequest);
    });
    rpc.handle(CALLBACK.prepareBinary, async (params) => {
      const { scope, data, fileName, mimeType } = PrepareBinary.parse(params);
      return this.#execute(scope).helpers.prepareBinaryData(Buffer.from(data), fileName, mimeType);
    });
    rpc.handle(CALLBACK.binary, async (params) => {
      const { scope, itemIndex, property, inputIndex } = Binary.parse(params);
      return this.#execute(scope).helpers.getBinaryDataBuffer(itemIndex, property, inputIndex);
    });
    rpc.handle(CALLBACK.credentials, async (params) => {
      const { scope, name } = Name.parse(params);
      const found = this.#get(scope);
      if (found.kind === "execute" || found.kind === "trigger" || found.kind === "webhook") return found.ctx.getCredentials(name);
      throw new WorkflowError("missing_credential", "No credential is available here");
    });
    rpc.handle(CALLBACK.http, async (params) => {
      const { scope, options } = Http.parse(params);
      const found = this.#get(scope);
      const request = options as unknown as HttpRequestOptions;
      if (found.kind === "execute" || found.kind === "trigger") return found.ctx.helpers.httpRequest(request);
      if (found.kind === "credential") return found.http(request);
      throw new WorkflowError("invalid_parameter", "HTTP requests are not available here");
    });
    rpc.onNotify(CALLBACK.report, (params) => this.#report(params));
    this.#installTrigger(rpc);
  }

  #installTrigger(rpc: RpcEndpoint): void {
    const trigger = (params: unknown) => this.#trigger(Ref.parse(params).scope);
    rpc.handleSync(CALLBACK.nodeParam, (params) => {
      const { scope, name } = Name.parse(params);
      const found = this.#get(scope);
      if (found.kind === "trigger" || found.kind === "manual" || found.kind === "webhook") return found.ctx.getNodeParameter(name);
      throw new WorkflowError("invalid_parameter", "No node parameters here");
    });
    rpc.handleSync(CALLBACK.triggerState, (params) => trigger(params).getState());
    rpc.handleSync(CALLBACK.triggerSetState, (params) => {
      const { patch } = Ref.extend({ patch: z.record(z.string(), z.unknown()) }).parse(params);
      trigger(params).setState(patch);
    });
    rpc.handleSync(CALLBACK.triggerStaticData, (params) => trigger(params).getStaticData());
    rpc.onNotify(CALLBACK.triggerSaveStatic, (params) => {
      const parsed = Data.safeParse(params);
      const found = parsed.success ? this.#scopes.get(parsed.data.scope) : undefined;
      if (parsed.success && found?.kind === "trigger") replaceContents(found.ctx.getStaticData(), parsed.data.data);
    });
    rpc.handleSync(CALLBACK.triggerRunning, (params) => trigger(params).isWorkflowRunning());
    rpc.handle(CALLBACK.triggerEmit, async (params) => {
      const { scope, items, options } = Emit.parse(params);
      return this.#trigger(scope).emit(items as Item[], options as EmitOptions | undefined);
    });
    rpc.handle(CALLBACK.triggerPathAllowed, async (params) => {
      const { scope, path } = Ref.extend({ path: z.string() }).parse(params);
      await this.#trigger(scope).assertPathAllowed(path);
    });
    rpc.onNotify(CALLBACK.triggerSchedule, (params) => {
      const parsed = Schedule.safeParse(params);
      if (!parsed.success) return;
      const { scope, at, callback } = parsed.data;
      const found = this.#scopes.get(scope);
      if (found?.kind === "trigger") found.ctx.schedule(new Date(at), () => rpc.notify("trigger.fire", { callback }));
    });
  }

  #get(id: number): Scope {
    const scope = this.#scopes.get(id);
    if (!scope) throw new WorkflowError("invalid_parameter", "This call already ended");
    return scope;
  }

  #execute(id: number): ExecuteContext {
    const scope = this.#get(id);
    if (scope.kind !== "execute") throw new WorkflowError("invalid_parameter", "Not a node's run");
    return scope.ctx;
  }

  #trigger(id: number): TriggerContext {
    const scope = this.#get(id);
    if (scope.kind !== "trigger") throw new WorkflowError("invalid_parameter", "Not an active trigger");
    return scope.ctx;
  }

  #report(params: unknown): void {
    const { scope: id, report } = (params ?? {}) as { scope?: unknown; report?: Report };
    const scope = typeof id === "number" ? this.#scopes.get(id) : undefined;
    if (!scope || !report || scope.kind === "credential") return;
    if (report.kind === "log") {
      const level = ["debug", "info", "warn", "error"].includes(report.level) ? report.level : "info";
      if (scope.kind !== "webhook") scope.ctx.logger[level](String(report.message), report.meta);
      return;
    }
    if (scope.kind !== "execute") return;
    const ctx = scope.ctx;
    if (report.kind === "progress") ctx.sendProgress(report.event as NodeProgressEvent);
    else if (report.kind === "cost") ctx.addCost(report.usage as { costUsd: number; tokens: Usage });
    else if (report.kind === "itemError") ctx.reportItemError(report.itemIndex, report.error as NodeError);
    else if (report.kind === "hint") ctx.addHint(String(report.message), report.type === "warning" ? "warning" : "info");
    else if (report.kind === "console" && Array.isArray(report.lines)) ctx.addConsoleOutput(report.lines.map(String));
  }
}

/** Puts `next`'s keys into `target`, which the engine keeps (static data, node context). */
export function replaceContents(target: Record<string, unknown>, next: Record<string, unknown>): void {
  for (const key of Object.keys(target)) if (!(key in next)) Reflect.deleteProperty(target, key);
  Object.assign(target, next);
}
