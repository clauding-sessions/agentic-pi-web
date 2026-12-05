// The public side of hosted forms (07 §5, 12 §2.2, P6): /form/<path>, /form-test/<path>,
// /form-waiting/<execution>/<token>; and the helpers the chat routes (chat-routes.ts) share.
// Outside the password like /webhook; each checks the node's own auth, rate limits and sizes.

import { timingSafeEqual } from "node:crypto";
import { hashResumeToken } from "../engine/resume-token.ts";
import type { RunResult } from "../engine/run-types.ts";
import type { HostedFormPage } from "../node-types.ts";
import type { WebhookResponse } from "../trigger-node-types.ts";
import { withDefaults } from "../parameters.ts";
import type { WorkflowService } from "../service.ts";
import type { ExecutionSummary, Item, WorkflowFile } from "../types.ts";
import { clientIp, readBody, respond, webhookContext, webhookSyncTimeoutMs } from "../triggers/webhook-router.ts";
import { FORM_NODE_TYPE, FORM_ROUTE_PREFIX, FORM_TRIGGER_TYPE } from "../nodes/hosted.ts";
import { FORM_PAGE_HEADERS, readDecision, readFormSubmission, renderCompletionPage, renderFormPage } from "./form-html.ts";

const MAX_FORM_BYTES = 16 * 1024 * 1024;

export const FORM_RATE_PER_MINUTE = 60;
export const GLOBAL_RATE_PER_MINUTE = 600;

export type Started = { executionId: string; done: Promise<ExecutionSummary>; result: Promise<RunResult | undefined> };

export function html(status: number, body: string, extra: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { ...FORM_PAGE_HEADERS, ...extra } });
}

export function notice(status: number, title: string, message: string): Response {
  return html(status, renderCompletionPage(title, message));
}

function sameHash(left: string, right: string): boolean {
  const a = Buffer.from(left, "hex");
  const b = Buffer.from(right, "hex");
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

export function shuttingDown(service: WorkflowService): boolean {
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

export function rateLimited(service: WorkflowService, key: string, limit: number): Response | undefined {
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
    console.error(`[pi2web:workflow] wf=${route.workflow.id} form failed:`, error instanceof Error ? error.message : error);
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
  service.triggers.testWebhooks.consume(route);
  console.warn(`[pi2web:workflow] wf=${route.workflow.id} node=${route.node.name} kind=${kind} exec=${started.executionId} form submitted`);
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
