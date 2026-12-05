// HTTP side of webhooks (07-triggers.md §4): /webhook/* and /webhook-test/* sit
// outside the password (proxy.ts matcher) and have only the node's own authentication.
// Checks in spec order: method → IP list → body size → rate limit → auth → dedupe → queue.

import { secretStrings } from "../credentials/store.ts";
import type { RunResult } from "../engine/run-types.ts";
import type { WebhookContext, WebhookRequestData, WebhookResponse } from "../trigger-node-types.ts";
import { getByPath, withDefaults } from "../parameters.ts";
import type { WorkflowService } from "../service.ts";
import type { ExecutionSummary, Item } from "../types.ts";
import { webhookOptions } from "../nodes/webhook.ts";
import { ipAllowed } from "../nodes/webhook-checks.ts";
import { publicBaseUrl } from "./urls.ts";

/** What `fetch` and `Response` take as a body (the DOM name, without the DOM library). */
type BodyInit = NonNullable<ConstructorParameters<typeof Response>[0]>;

const GLOBAL_RATE_PER_MINUTE = 600;
const DEFAULT_SYNC_TIMEOUT_MS = 300_000;

export function webhookSyncTimeoutMs(environment: NodeJS.ProcessEnv = process.env): number {
  const value = Number(environment.P2W_WEBHOOK_SYNC_TIMEOUT_MS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_SYNC_TIMEOUT_MS;
}

/** Sliding one-minute windows; lives on the service so every route bundle shares it. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** 0 when allowed (and counted), else seconds until a slot frees up. */
  take(key: string, limit: number): number {
    const now = this.now();
    const window = (this.hits.get(key) ?? []).filter((at) => now - at < 60_000);
    if (window.length >= limit) {
      this.hits.set(key, window);
      return Math.max(1, Math.ceil((60_000 - (now - (window[0] ?? now))) / 1000));
    }
    window.push(now);
    this.hits.set(key, window);
    if (this.hits.size > 10_000) {
      for (const [entry, times] of this.hits) if (!times.some((at) => now - at < 60_000)) this.hits.delete(entry);
    }
    return 0;
  }
}

export function respond(response: WebhookResponse, extraHeaders: Record<string, string> = {}): Response {
  const headers = new Headers({ "Cache-Control": "no-store", ...extraHeaders, ...(response.headers ?? {}) });
  let body: BodyInit | null = null;
  if (response.body !== undefined && response.body !== null) {
    if (Buffer.isBuffer(response.body)) body = new Uint8Array(response.body);
    else if (typeof response.body === "string") {
      body = response.body;
      if (!headers.has("content-type")) headers.set("content-type", "text/plain; charset=utf-8");
    } else {
      body = JSON.stringify(response.body);
      if (!headers.has("content-type")) headers.set("content-type", "application/json");
    }
  }
  const status = Number.isInteger(response.status) && response.status >= 200 && response.status <= 599 ? response.status : 200;
  return new Response([204, 205, 304].includes(status) ? null : body, { status, headers });
}

export function jsonError(status: number, code: string, message: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): Response {
  return respond({ status, body: { code, message, ...extra } }, headers);
}

/**
 * The nearest proxy's view: the rightmost X-Forwarded-For entry (a client can prepend anything,
 * the reverse proxy appends the address it saw). Route handlers see no socket address, so the
 * IP allow-list needs a reverse proxy (docs/workflows-deploy.md).
 */
export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",").map((part) => part.trim()).filter(Boolean).pop();
  return forwarded || request.headers.get("x-real-ip")?.trim() || "127.0.0.1";
}

/** Reads the body up to `limit` bytes; null when it is larger. */
export async function readBody(request: Request, limit: number): Promise<Buffer | null> {
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export function corsHeaders(request: Request, allowed: readonly string[]): Record<string, string> {
  const origin = request.headers.get("origin");
  if (!origin || allowed.length === 0) return {};
  if (!allowed.includes("*") && !allowed.includes(origin)) return {};
  return { "Access-Control-Allow-Origin": allowed.includes("*") ? "*" : origin, Vary: "Origin" };
}

function lastNodeBody(result: RunResult | undefined, mode: string): unknown {
  const items: Item[] = result?.lastNodeOutput ?? [];
  if (mode === "noData") return undefined;
  if (mode === "allEntries") return items.map((item) => item.json);
  return items[0]?.json ?? {};
}

/** The context a webhook node's `handle()` gets; decrypted secrets land in `secrets` for masking. */
export function webhookContext(service: WorkflowService, route: { node: WebhookContext["node"]; workflow: { id: string; name: string } }, params: Record<string, unknown>, secrets: Set<string>): WebhookContext {
  return {
    node: route.node,
    workflow: { id: route.workflow.id, name: route.workflow.name },
    getNodeParameter: <T>(name: string, fallback?: T) => ((name in params ? params[name] : getByPath(params as never, name)) ?? fallback) as T,
    getCredentials: async (name) => {
      const reference = route.node.credentials?.[name];
      if (!reference?.id) throw Object.assign(new Error(`The webhook has no ${name} credential`), { code: "missing_credential" });
      const credential = service.credentials.decrypt(reference.id);
      if (credential.summary.type !== name) throw Object.assign(new Error(`Credential "${credential.summary.name}" is no ${name} credential`), { code: "missing_credential" });
      for (const secret of secretStrings(credential.data)) secrets.add(secret);
      return credential.data;
    },
  };
}

export async function handleWebhook(service: WorkflowService, request: Request, kind: "production" | "test", segments: string[]): Promise<Response> {
  const triggers = service.triggers;
  if (triggers.status === "draining" || triggers.status === "stopped") {
    return jsonError(503, "shutting_down", "Pi2Web is shutting down", {}, { "Retry-After": "30" });
  }
  const path = segments.join("/");
  const method = request.method.toUpperCase();
  const prefix = kind === "test" ? "webhook-test" : "webhook";

  if (method === "OPTIONS") {
    const wanted = request.headers.get("access-control-request-method") ?? "POST";
    const found = triggers.findWebhook(kind, wanted, path);
    if (!("route" in found)) return new Response(null, { status: 204 });
    const allowed = webhookOptions(withDefaults(service.registry.get(found.route.node.type)?.definition.properties ?? [], found.route.node.parameters)).allowedOrigins;
    const cors = corsHeaders(request, allowed);
    return new Response(null, {
      status: 204,
      headers: Object.keys(cors).length ? { ...cors, "Access-Control-Allow-Methods": wanted, "Access-Control-Allow-Headers": request.headers.get("access-control-request-headers") ?? "*", "Access-Control-Max-Age": "600" } : {},
    });
  }

  const found = triggers.findWebhook(kind, method, path);
  if (!("route" in found)) {
    if (found.status === 405) return jsonError(405, "method_not_allowed", `${method} is not allowed for this webhook`);
    return jsonError(404, "webhook_not_registered", `The webhook "${method} ${path}" is not registered`, {
      hint: kind === "test"
        ? "Click \"Listen for test event\" in the workflow editor, then call this URL within 120 seconds"
        : "Activate the workflow to use its production URL",
    });
  }
  const { route, params: pathParams } = found;
  // Form and chat triggers answer only at their own pages (/form, /chat).
  if (route.node.type === "pi.formTrigger" || route.node.type === "pi.chatTrigger") {
    return jsonError(404, "webhook_not_registered", `The webhook "${method} ${path}" is not registered`);
  }
  const registered = service.registry.get(route.node.type);
  const webhook = registered?.definition.webhook;
  if (!registered || !webhook) return jsonError(500, "webhook_not_registered", "The webhook node type is missing");
  const params = withDefaults(registered.definition.properties, route.node.parameters);
  const options = webhookOptions(params);
  const cors = corsHeaders(request, options.allowedOrigins);
  const ip = clientIp(request);
  const label = `wf=${route.workflow.id} node=${route.node.name} kind=${kind}`;

  // IP list before the body is read (the node checks it again with the same answer).
  if (options.ipWhitelist.length) {
    if (!ipAllowed(ip, options.ipWhitelist)) return jsonError(403, "ip_not_allowed", "IP not allowed", {}, cors);
  }
  // Body size (Content-Length first, then while reading).
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > options.maxBodyBytes) return jsonError(413, "payload_too_large", "The request body is too large", {}, cors);
  const rawBody = await readBody(request, options.maxBodyBytes);
  if (!rawBody) return jsonError(413, "payload_too_large", "The request body is too large", {}, cors);

  const retryRoute = triggers.rateLimiter.take(`${route.workflow.id}:${route.node.id}:${kind}`, options.rateLimitPerMinute);
  const retryGlobal = retryRoute ? 0 : triggers.rateLimiter.take("global", GLOBAL_RATE_PER_MINUTE);
  if (retryRoute || retryGlobal) {
    return jsonError(429, "rate_limited", "Too many requests", {}, { ...cors, "Retry-After": String(retryRoute || retryGlobal) });
  }

  const secrets = new Set<string>();
  const url = new URL(request.url);
  const query: Record<string, string | string[]> = {};
  for (const [key, value] of url.searchParams) {
    const existing = query[key];
    query[key] = existing === undefined ? value : Array.isArray(existing) ? [...existing, value] : [existing, value];
  }
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  const webhookUrl = `${publicBaseUrl(request, service.settings.get().publicUrl)}/${prefix}/${route.path}`;
  const data: WebhookRequestData = {
    method,
    path,
    params: pathParams,
    query,
    headers,
    rawBody,
    ip,
    webhookUrl,
    executionMode: kind,
  };
  const ctx = webhookContext(service, route, params, secrets);

  let outcome;
  try {
    outcome = await webhook.handle(ctx, data);
  } catch (error) {
    console.error(`[pi2web:workflow] ${label} webhook failed:`, error instanceof Error ? error.message : error);
    return jsonError(500, (error as { code?: string }).code ?? "webhook_failed", "The webhook could not be processed", {}, cors);
  }
  if (outcome.reject) return respond(outcome.reject, cors);
  const items = outcome.items ?? [];

  if (outcome.dedupeKey && kind === "production") {
    const existing = triggers.triggerState.dedupe(route.workflow.id, outcome.dedupeKey);
    if (existing) return respond({ status: 200, body: { deduplicated: true, executionId: existing } }, cors);
  }

  const responseMode = webhook.responseMode(params);
  let answer: ((response: WebhookResponse) => void) | undefined;
  const answered = new Promise<WebhookResponse>((resolve) => { answer = resolve; });
  let answeredOnce = false;
  const sendWebhookResponse = (response: WebhookResponse) => {
    if (answeredOnce) return false;
    answeredOnce = true;
    answer?.(response);
    return true;
  };

  let started: { executionId: string; done: Promise<ExecutionSummary>; result: Promise<RunResult | undefined> };
  try {
    started = service.run({
      workflow: structuredClone(route.workflow),
      mode: kind === "test" ? "manual" : "webhook",
      triggerNode: route.node.name,
      triggerItems: items,
      secrets: [...secrets],
      ...(responseMode === "responseNode" ? { sendWebhookResponse } : {}),
    });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "queue_full") return jsonError(503, "queue_full", "The execution queue is full", {}, { ...cors, "Retry-After": "30" });
    console.error(`[pi2web:workflow] ${label} could not start:`, error instanceof Error ? error.message : error);
    return jsonError(503, code ?? "manager_unavailable", "The workflow could not be started", {}, { ...cors, "Retry-After": "30" });
  }
  triggers.testWebhooks.consume(route);
  if (outcome.dedupeKey && kind === "production") triggers.triggerState.rememberDedupe(route.workflow.id, outcome.dedupeKey, started.executionId);
  console.warn(`[pi2web:workflow] ${label} exec=${started.executionId} ${method} /${prefix}/${path}`);
  const executionHeaders = { ...cors, "X-Pi-Execution-Id": started.executionId };
  const responseCode = Number(params.responseCode ?? 200);

  if (responseMode === "onReceived") {
    return respond({ status: responseCode, body: { message: "Workflow was started", executionId: started.executionId } }, executionHeaders);
  }

  const timeoutMs = webhookSyncTimeoutMs();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
    timer.unref?.();
  });
  try {
    if (responseMode === "responseNode") {
      const first = await Promise.race([answered, started.done.then(() => "finished" as const), timeout]);
      if (first === "timeout") return jsonError(504, "webhook_timeout", "The workflow did not respond in time", { executionId: started.executionId }, executionHeaders);
      if (first === "finished") {
        // A response node may have answered in the run's last step.
        if (answeredOnce) return respond(await answered, executionHeaders);
        return jsonError(500, "no_response_node", "No response node reached", { executionId: started.executionId }, executionHeaders);
      }
      return respond(first, executionHeaders);
    }
    const finished = await Promise.race([Promise.all([started.done, started.result]), timeout]);
    if (finished === "timeout") return jsonError(504, "webhook_timeout", "The workflow did not finish in time", { executionId: started.executionId }, executionHeaders);
    const [summary, result] = finished;
    if (summary.status !== "success") {
      return jsonError(500, "workflow_failed", "Error in workflow", { executionId: started.executionId }, executionHeaders);
    }
    return respond({ status: responseCode, body: lastNodeBody(result, String(params.responseData ?? "firstEntryJson")) }, executionHeaders);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
