// [agentic-fork] The public side of hosted forms and chats (07 §5, 12 §2.2, P6): /form/<path>,
// /form-test/<path>, /form-waiting/<execution>/<token>, /chat/<id>, /chat-test/<id>. Outside the
// password like /webhook; each checks the node's own auth, rate limits and sizes.

import { randomBytes, timingSafeEqual } from "crypto";
import { hashResumeToken } from "../engine/manager";
import type { RunResult } from "../engine/runner";
import { subscribeExecutionEvents } from "../engine/events";
import type { HostedFormPage, WebhookResponse } from "../node-types";
import { withDefaults } from "../parameters";
import type { WorkflowService } from "../service";
import type { ExecutionSummary, Item, WorkflowFile } from "../types";
import { clientIp, corsHeaders, jsonError, readBody, respond, webhookContext, webhookSyncTimeoutMs } from "../triggers/webhook-router";
import { CHAT_ROUTE_PREFIX, CHAT_TRIGGER_TYPE, checkHostedAuth, FORM_NODE_TYPE, FORM_ROUTE_PREFIX, FORM_TRIGGER_TYPE } from "../nodes/hosted";
import { escapeHtml, FORM_PAGE_HEADERS, readDecision, readFormSubmission, renderCompletionPage, renderFormPage } from "./form-html";

const MAX_FORM_BYTES = 16 * 1024 * 1024;
const MAX_CHAT_BYTES = 256 * 1024;
const FORM_RATE_PER_MINUTE = 60;
const GLOBAL_RATE_PER_MINUTE = 600;

type Started = { executionId: string; done: Promise<ExecutionSummary>; result: Promise<RunResult | undefined> };

function html(status: number, body: string, extra: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { ...FORM_PAGE_HEADERS, ...extra } });
}

function notice(status: number, title: string, message: string): Response {
  return html(status, renderCompletionPage(title, message));
}

function sameHash(left: string, right: string): boolean {
  const a = Buffer.from(left, "hex");
  const b = Buffer.from(right, "hex");
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

function shuttingDown(service: WorkflowService): boolean {
  return service.triggers.status === "draining" || service.triggers.status === "stopped";
}

interface Completion {
  title: string;
  message: string;
  redirectUrl?: string;
}

/** The completion page, or a redirect to an http(s) address. */
function completionResponse(completion: Completion, status = 200): Response {
  if (completion.redirectUrl && /^https?:\/\//i.test(completion.redirectUrl)) {
    return new Response(null, { status: 303, headers: { Location: completion.redirectUrl, "Cache-Control": "no-store" } });
  }
  return notice(status, completion.title, completion.message);
}

/** The completion a Form node (operation `completion`) produced in this run, latest first. */
function completionOf(workflow: WorkflowFile, result: RunResult | undefined): Completion | undefined {
  if (!result) return undefined;
  let best: { at: number; value: Completion } | undefined;
  for (const node of workflow.nodes) {
    if (node.type !== FORM_NODE_TYPE || node.parameters.operation !== "completion") continue;
    for (const run of result.runData[node.name] ?? []) {
      const value = (run.data?.main?.[0]?.[0]?.json as { formCompletion?: { title?: unknown; message?: unknown; redirectUrl?: unknown } } | undefined)?.formCompletion;
      if (!value || (best && best.at > run.startTime)) continue;
      best = { at: run.startTime, value: { title: String(value.title ?? ""), message: String(value.message ?? ""), ...(typeof value.redirectUrl === "string" && value.redirectUrl ? { redirectUrl: value.redirectUrl } : {}) } };
    }
  }
  return best?.value;
}

function triggerCompletion(workflow: WorkflowFile, service: WorkflowService): Completion & { responseMode: string } {
  const node = workflow.nodes.find((entry) => entry.type === FORM_TRIGGER_TYPE);
  const definition = service.registry.get(FORM_TRIGGER_TYPE)?.definition;
  const params = node && definition ? withDefaults(definition.properties, node.parameters) : {};
  return {
    title: String(params.completionTitle ?? "Thank you"),
    message: String(params.completionMessage ?? ""),
    ...(params.completionType === "redirect" && typeof params.redirectUrl === "string" && params.redirectUrl.trim() ? { redirectUrl: params.redirectUrl.trim() } : {}),
    responseMode: String(params.responseMode ?? "onReceived"),
  };
}

/** After a submission: the next page (a form wait), the completion, or "received" when it takes long. */
async function answerAfterSubmit(service: WorkflowService, workflow: WorkflowFile, started: Started, waitForEnd: boolean): Promise<Response> {
  const fallback = triggerCompletion(workflow, service);
  if (!waitForEnd) return completionResponse(fallback);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), webhookSyncTimeoutMs());
    timer.unref?.();
  });
  try {
    const result = await Promise.race([started.result, timeout]);
    if (result === "timeout") return notice(202, fallback.title, fallback.message || "Your answer was received and is being processed.");
    if (result?.status === "waiting" && result.wait?.form && result.resumeToken) {
      // A relative address: it works behind any reverse proxy and needs no public URL.
      return new Response(null, { status: 303, headers: { Location: `/form-waiting/${encodeURIComponent(started.executionId)}/${result.resumeToken}`, "Cache-Control": "no-store" } });
    }
    if (!result || result.status === "error") return notice(500, "Something went wrong", "The form was received, but the workflow failed. Please try again later.");
    return completionResponse(completionOf(workflow, result) ?? fallback);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function hasFormPages(workflow: WorkflowFile): boolean {
  return workflow.nodes.some((node) => node.type === FORM_NODE_TYPE && !node.disabled);
}

function rateLimited(service: WorkflowService, key: string, limit: number): Response | undefined {
  const retry = service.triggers.rateLimiter.take(key, limit) || service.triggers.rateLimiter.take("global", GLOBAL_RATE_PER_MINUTE);
  return retry ? notice(429, "Too many requests", `Please try again in ${retry} s.`) : undefined;
}

// ------------------------------------------------------------------ /form, /form-test

export async function handleHostedForm(service: WorkflowService, request: Request, kind: "production" | "test", segments: string[]): Promise<Response> {
  if (shuttingDown(service)) return notice(503, "Not available", "Please try again in a minute.");
  const method = request.method.toUpperCase() === "HEAD" ? "GET" : request.method.toUpperCase();
  const found = service.triggers.findWebhook(kind, method, `${FORM_ROUTE_PREFIX}${segments.join("/")}`);
  if (!("route" in found) || found.route.node.type !== FORM_TRIGGER_TYPE) {
    return notice(404, "Form not found", kind === "test" ? "Click “Listen for test event” in the workflow editor, then open this address within 120 seconds." : "This form is not active.");
  }
  const { route } = found;
  const registered = service.registry.get(route.node.type);
  const webhook = registered?.definition.webhook;
  if (!registered || !webhook) return notice(500, "Form not available", "The form node type is missing.");
  const params = withDefaults(registered.definition.properties, route.node.parameters);
  // Every method counts: a GET checks Basic Auth too, so it must not allow guessing at full speed.
  const limited = rateLimited(service, `${route.workflow.id}:${route.node.id}:${kind}:${method === "POST" ? "post" : "get"}`, method === "POST" ? FORM_RATE_PER_MINUTE : FORM_RATE_PER_MINUTE * 2);
  if (limited) return limited;
  if (Number(request.headers.get("content-length") ?? "0") > MAX_FORM_BYTES) return notice(413, "Too large", "The submission is larger than 16 MB.");
  const rawBody = method === "POST" ? await readBody(request, MAX_FORM_BYTES) : Buffer.alloc(0);
  if (!rawBody) return notice(413, "Too large", "The submission is larger than 16 MB.");
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  const secrets = new Set<string>();
  const url = new URL(request.url);
  let outcome;
  try {
    outcome = await webhook.handle(webhookContext(service, route, params, secrets), {
      method,
      path: segments.join("/"),
      params: {},
      query: Object.fromEntries(url.searchParams),
      headers,
      rawBody,
      ip: clientIp(request),
      webhookUrl: url.pathname,
      executionMode: kind,
    });
  } catch (error) {
    console.error(`[pi-web:workflow] wf=${route.workflow.id} form failed:`, error instanceof Error ? error.message : error);
    return notice(500, "Form not available", "The form could not be processed.");
  }
  if (outcome.reject) return respond(outcome.reject);
  // "Respond to Webhook" answers the browser itself (any status, HTML, a redirect).
  let answer: ((response: WebhookResponse) => void) | undefined;
  const answered = new Promise<WebhookResponse>((resolve) => {
    answer = resolve;
  });
  let answeredOnce = false;
  const byResponseNode = params.responseMode === "responseNode";
  let started: Started;
  try {
    started = service.run({
      workflow: structuredClone(route.workflow),
      mode: kind === "test" ? "manual" : "webhook",
      triggerNode: route.node.name,
      triggerItems: outcome.items ?? [],
      secrets: [...secrets],
      ...(byResponseNode ? {
        sendWebhookResponse: (response: WebhookResponse) => {
          if (answeredOnce) return false;
          answeredOnce = true;
          answer?.(response);
          return true;
        },
      } : {}),
    });
  } catch (error) {
    const code = (error as { code?: string }).code;
    return notice(503, "Not available", code === "queue_full" ? "Too many submissions right now. Please try again in a minute." : "The form could not be submitted. Please try again in a minute.");
  }
  service.triggers.consumeTest(route);
  console.log(`[pi-web:workflow] wf=${route.workflow.id} node=${route.node.name} kind=${kind} exec=${started.executionId} form submitted`);
  if (byResponseNode) return answerByResponseNode(started, answered, () => answeredOnce);
  return answerAfterSubmit(service, route.workflow, started, hasFormPages(route.workflow) || params.responseMode === "lastNode");
}

async function answerByResponseNode(started: Started, answered: Promise<WebhookResponse>, isAnswered: () => boolean): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), webhookSyncTimeoutMs());
    timer.unref?.();
  });
  try {
    const first = await Promise.race([answered, started.done.then(() => "finished" as const), timeout]);
    if (first === "timeout") return notice(202, "Received", "Your answer was received and is being processed.");
    if (first === "finished") {
      if (isAnswered()) return respond(await answered);
      return notice(500, "Something went wrong", "The form was received, but the workflow sent no answer.");
    }
    return respond(first);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ------------------------------------------------------------------ /form-waiting/<execution>/<token>

export async function handleFormWaiting(service: WorkflowService, request: Request, executionId: string, token: string): Promise<Response> {
  const method = request.method.toUpperCase() === "HEAD" ? "GET" : request.method.toUpperCase();
  const limited = rateLimited(service, `form-waiting:${executionId}`, FORM_RATE_PER_MINUTE);
  if (limited) return limited;
  const state = service.manager.waitingState(executionId);
  // One answer for "no such page", "wrong token" and "already sent": nothing about the run leaks.
  const form = state?.request.form as HostedFormPage | undefined;
  if (!form || !state?.tokenHash || !sameHash(state.tokenHash, hashResumeToken(token))) {
    return notice(404, "Form not available", "This page was already submitted or is no longer open.");
  }
  if (method === "GET") return html(200, renderFormPage(form));
  if (method !== "POST") return notice(405, "Not allowed", "Submit the form instead.");
  if (Number(request.headers.get("content-length") ?? "0") > MAX_FORM_BYTES) return notice(413, "Too large", "The submission is larger than 16 MB.");
  const rawBody = await readBody(request, MAX_FORM_BYTES);
  if (!rawBody) return notice(413, "Too large", "The submission is larger than 16 MB.");
  const submission = await readFormSubmission(form.fields, request.headers.get("content-type") ?? "", rawBody, { submittedAt: new Date().toISOString() });
  if ("error" in submission) return html(422, renderFormPage(form, { error: submission.error, values: submission.values }));
  if (form.buttons?.length) {
    const decision = await readDecision(form.buttons, request.headers.get("content-type") ?? "", rawBody);
    if (!decision) return html(422, renderFormPage(form, { error: "Choose one of the buttons.", values: submission.values }));
    submission.item.json.__decision = decision;
  }
  const summary = service.executions.get(executionId);
  const data = service.executions.getData(executionId);
  const started = service.manager.resume(executionId, { items: [submission.item as Item] });
  if (!started || !data || !summary) return notice(409, "Already submitted", "This page was submitted already.");
  return answerAfterSubmit(service, data.workflow, { executionId, ...started }, true);
}

// ------------------------------------------------------------------ /chat, /chat-test

function chatPage(options: { title: string; greeting: string; placeholder: string; endpoint: string; storageKey: string; nonce: string }): string {
  const config = JSON.stringify({ endpoint: options.endpoint, greeting: options.greeting, storageKey: options.storageKey }).replace(/</g, "\\u003c");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(options.title)}</title><style>
:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--text:#1d2129;--muted:#5d6470;--border:#d5d9e0;--accent:#3b5bdb;--me:#e7ecff}
@media (prefers-color-scheme:dark){:root{--bg:#15171b;--card:#1e2127;--text:#e6e8eb;--muted:#9aa1ad;--border:#363b44;--accent:#748ffc;--me:#2a3150}}
*{box-sizing:border-box}html,body{height:100%}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;display:flex;flex-direction:column}
header{padding:12px 16px;border-bottom:1px solid var(--border);background:var(--card);font-weight:600}
#log{flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:10px;max-width:760px;width:100%;margin:0 auto}
.msg{padding:10px 14px;border-radius:12px;max-width:85%;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--card);border:1px solid var(--border)}
.me{align-self:flex-end;background:var(--me)}.status{color:var(--muted);font-size:.85rem}.error{border-color:#c92a2a}
form{display:flex;gap:8px;padding:12px 16px;border-top:1px solid var(--border);background:var(--card);max-width:760px;width:100%;margin:0 auto}
textarea{flex:1;font:inherit;color:inherit;background:transparent;border:1px solid var(--border);border-radius:8px;padding:10px 12px;resize:none;min-height:44px;max-height:160px}
button{font:inherit;font-weight:600;color:#fff;background:var(--accent);border:0;border-radius:8px;padding:0 18px;cursor:pointer}button:disabled{opacity:.5;cursor:default}
</style></head><body><header>${escapeHtml(options.title)}</header><div id="log" aria-live="polite"></div>
<form id="f"><textarea id="t" rows="1" placeholder="${escapeHtml(options.placeholder)}" aria-label="${escapeHtml(options.placeholder)}"></textarea><button id="b" type="submit">Send</button></form>
<script nonce="${options.nonce}">(function(){var c=${config};var log=document.getElementById("log"),f=document.getElementById("f"),t=document.getElementById("t"),b=document.getElementById("b");
var sid;try{sid=sessionStorage.getItem(c.storageKey)}catch(e){}if(!sid){sid=(crypto.randomUUID?crypto.randomUUID():String(Date.now())+Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9_-]/g,"");try{sessionStorage.setItem(c.storageKey,sid)}catch(e){}}
function add(text,cls){var d=document.createElement("div");d.className="msg "+(cls||"");d.textContent=text;log.appendChild(d);log.scrollTop=log.scrollHeight;return d}
if(c.greeting)add(c.greeting);
t.addEventListener("keydown",function(e){if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();f.requestSubmit()}});
f.addEventListener("submit",async function(e){e.preventDefault();var text=t.value.trim();if(!text||b.disabled)return;t.value="";add(text,"me");b.disabled=true;var out=add("…","status"),got="";
try{var r=await fetch(c.endpoint,{method:"POST",headers:{"content-type":"application/json",accept:"application/x-ndjson"},body:JSON.stringify({sessionId:sid,chatInput:text})});
if(!r.ok||!r.body){var j={};try{j=await r.json()}catch(x){}out.className="msg error";out.textContent=j.message||("Error "+r.status);return}
var rd=r.body.getReader(),dec=new TextDecoder(),buf="";for(;;){var s=await rd.read();if(s.done)break;buf+=dec.decode(s.value,{stream:true});var lines=buf.split("\\n");buf=lines.pop();
for(var i=0;i<lines.length;i++){if(!lines[i])continue;var m=JSON.parse(lines[i]);if(m.type==="delta"){got+=m.text;out.className="msg";out.textContent=got}else if(m.type==="tool"){if(!got)out.textContent="… "+m.name}else if(m.type==="done"){out.className="msg";out.textContent=m.text||got||"(no answer)"}else if(m.type==="error"){out.className="msg error";out.textContent=m.message}}log.scrollTop=log.scrollHeight}}
catch(x){out.className="msg error";out.textContent="The connection was lost."}finally{b.disabled=false;t.focus()}});})();</script></body></html>`;
}

/** The answer of a chat run: the last node's chosen field, else text / output / answer / message. */
export function chatAnswer(items: Item[] | undefined, field: string): string {
  const json = items?.[0]?.json ?? {};
  for (const key of field ? [field] : ["text", "output", "answer", "message", "response"]) {
    const value = json[key];
    if (typeof value === "string" && value) return value;
  }
  return Object.keys(json).length ? JSON.stringify(json) : "";
}

export async function handleHostedChat(service: WorkflowService, request: Request, kind: "production" | "test", segments: string[]): Promise<Response> {
  if (shuttingDown(service)) return jsonError(503, "shutting_down", "Pi Web is shutting down", {}, { "Retry-After": "30" });
  const method = request.method.toUpperCase();
  const lookup = method === "OPTIONS" ? (request.headers.get("access-control-request-method") ?? "POST").toUpperCase() : method === "HEAD" ? "GET" : method;
  const found = service.triggers.findWebhook(kind, lookup, `${CHAT_ROUTE_PREFIX}${segments.join("/")}`);
  if (!("route" in found) || found.route.node.type !== CHAT_TRIGGER_TYPE) {
    if (lookup === "GET") return notice(404, "Chat not found", kind === "test" ? "Click “Listen for test event” in the workflow editor, then open this address within 120 seconds." : "This chat is not active.");
    return jsonError(404, "chat_not_found", "This chat is not active");
  }
  const { route } = found;
  const registered = service.registry.get(route.node.type)!;
  const params = withDefaults(registered.definition.properties, route.node.parameters);
  const options = (params.options ?? {}) as { allowedOrigins?: string; rateLimitPerMinute?: number; responseField?: string };
  const allowed = String(options.allowedOrigins ?? "").split(",").map((origin) => origin.trim()).filter(Boolean);
  const cors = corsHeaders(request, allowed);
  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: Object.keys(cors).length ? { ...cors, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "content-type, authorization", "Access-Control-Max-Age": "600" } : {} });
  }
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  const secrets = new Set<string>();
  const ctx = webhookContext(service, route, params, secrets);
  if (lookup === "GET") {
    if (params.mode === "embedded") return jsonError(404, "chat_not_found", "This chat has no page; POST messages to this address");
    const pageLimited = rateLimited(service, `${route.workflow.id}:${route.node.id}:${kind}:get`, FORM_RATE_PER_MINUTE * 2);
    if (pageLimited) return pageLimited;
    const denied = await checkHostedAuth(ctx, { headers }, "Chat");
    if (denied) return respond(denied);
    service.triggers.touchTest(route);
    const nonce = randomBytes(16).toString("base64");
    const body = chatPage({
      title: String(params.title ?? "Chat"),
      greeting: String(params.initialMessage ?? ""),
      placeholder: String(params.placeholder ?? "Type a message…"),
      endpoint: new URL(request.url).pathname,
      storageKey: `pi-chat:${route.node.webhookId ?? route.node.id}`,
      nonce,
    });
    return html(200, body, { "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'self'` });
  }
  const limited = service.triggers.rateLimiter.take(`${route.workflow.id}:${route.node.id}:${kind}`, Math.max(1, Number(options.rateLimitPerMinute ?? 30))) || service.triggers.rateLimiter.take("global", GLOBAL_RATE_PER_MINUTE);
  if (limited) return jsonError(429, "rate_limited", "Too many messages", {}, { ...cors, "Retry-After": String(limited) });
  if (Number(request.headers.get("content-length") ?? "0") > MAX_CHAT_BYTES) return jsonError(413, "payload_too_large", "The message is too large", {}, cors);
  const rawBody = await readBody(request, MAX_CHAT_BYTES);
  if (!rawBody) return jsonError(413, "payload_too_large", "The message is too large", {}, cors);
  const url = new URL(request.url);
  let outcome;
  try {
    outcome = await registered.definition.webhook!.handle(ctx, { method, path: segments.join("/"), params: {}, query: Object.fromEntries(url.searchParams), headers, rawBody, ip: clientIp(request), webhookUrl: url.pathname, executionMode: kind });
  } catch (error) {
    console.error(`[pi-web:workflow] wf=${route.workflow.id} chat failed:`, error instanceof Error ? error.message : error);
    return jsonError(500, "chat_failed", "The message could not be processed", {}, cors);
  }
  if (outcome.reject) return respond(outcome.reject, cors);
  let started: Started;
  try {
    started = service.run({ workflow: structuredClone(route.workflow), mode: kind === "test" ? "manual" : "webhook", triggerNode: route.node.name, triggerItems: outcome.items ?? [], secrets: [...secrets] });
  } catch (error) {
    const code = (error as { code?: string }).code;
    return jsonError(503, code === "queue_full" ? "queue_full" : "manager_unavailable", "The chat is busy, please try again in a minute", {}, { ...cors, "Retry-After": "30" });
  }
  service.triggers.touchTest(route);
  const executionId = started.executionId;
  const field = String(options.responseField ?? "").trim();
  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const send = (message: Record<string, unknown>) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(message)}\n`));
        } catch {
          open = false;
        }
      };
      const end = () => {
        if (!open) return;
        open = false;
        unsubscribe?.();
        if (timer) clearTimeout(timer);
        try {
          controller.close();
        } catch {
          // already closed by the client
        }
      };
      send({ type: "start", executionId });
      unsubscribe = subscribeExecutionEvents((event) => {
        if (event.type !== "node_progress" || event.executionId !== executionId) return;
        const progress = event.progress as { kind: string; delta?: string; toolName?: string; phase?: string };
        if (progress.kind === "agent_delta" && progress.delta) send({ type: "delta", text: progress.delta });
        else if (progress.kind === "agent_tool" && progress.phase === "start") send({ type: "tool", name: progress.toolName });
      });
      timer = setTimeout(() => {
        send({ type: "error", message: "The answer takes too long; it continues in the background." });
        end();
      }, webhookSyncTimeoutMs());
      timer.unref?.();
      void Promise.all([started.done, started.result]).then(([summary, result]) => {
        if (summary.status === "success") send({ type: "done", text: chatAnswer(result?.lastNodeOutput, field) });
        else if (summary.status === "waiting") send({ type: "done", text: "" });
        else send({ type: "error", message: "Sorry, something went wrong." });
        end();
      }, () => {
        send({ type: "error", message: "Sorry, something went wrong." });
        end();
      });
    },
    cancel() {
      unsubscribe?.();
      if (timer) clearTimeout(timer);
    },
  });
  return new Response(stream, { status: 200, headers: { ...cors, "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "X-Pi-Execution-Id": executionId } });
}

// ------------------------------------------------------------------ Next route handlers

type PathContext = { params: Promise<{ path?: string[] }> };

async function withService(run: (service: WorkflowService) => Promise<Response>): Promise<Response> {
  try {
    const { getWorkflowService } = await import("../service");
    const service = getWorkflowService();
    await service.started;
    return await run(service);
  } catch (error) {
    console.error("[pi-web:workflow] hosted page failed:", error instanceof Error ? error.message : error);
    return notice(503, "Not available", "Workflows are not available right now.");
  }
}

export function hostedFormHandlers(kind: "production" | "test") {
  const handler = async (request: Request, { params }: PathContext) => {
    const { path = [] } = await params;
    return withService((service) => handleHostedForm(service, request, kind, path));
  };
  return { GET: handler, HEAD: handler, POST: handler };
}

export function hostedChatHandlers(kind: "production" | "test") {
  const handler = async (request: Request, { params }: PathContext) => {
    const { path = [] } = await params;
    return withService((service) => handleHostedChat(service, request, kind, path));
  };
  return { GET: handler, HEAD: handler, POST: handler, OPTIONS: handler };
}

export async function formWaitingHandler(request: Request, { params }: { params: Promise<{ executionId: string; token: string }> }): Promise<Response> {
  const { executionId, token } = await params;
  return withService((service) => handleFormWaiting(service, request, executionId, token));
}
