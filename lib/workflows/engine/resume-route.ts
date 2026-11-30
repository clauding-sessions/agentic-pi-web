// [agentic-fork] ALL /webhook-waiting/<execution>/<token> (08 §8): public, the token is the guard
// (32 random bytes, kept as SHA-256, valid for one wait). The request becomes the Wait node's item.

import { timingSafeEqual } from "crypto";
import { getWorkflowService } from "../service";
import { webhookSyncTimeoutMs } from "../triggers/webhook-router";
import { hashResumeToken } from "./manager";

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const RATE_PER_MINUTE = 60;

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function sameHash(left: string, right: string): boolean {
  const a = Buffer.from(left, "hex");
  const b = Buffer.from(right, "hex");
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

async function readBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) throw Object.assign(new Error("too large"), { status: 413 });
  if (!text) return {};
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  if (type.includes("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(text));
  return text;
}

type Context = { params: Promise<{ executionId: string; token: string }> };

export async function resumeWebhook(request: Request, { params }: Context): Promise<Response> {
  const { executionId, token } = await params;
  let service;
  try {
    service = getWorkflowService();
    await service.started;
  } catch {
    return json(503, { code: "manager_unavailable", message: "Workflows are not available" });
  }
  const retry = service.triggers.rateLimiter.take(`resume:${executionId}`, RATE_PER_MINUTE);
  if (retry) return new Response(JSON.stringify({ code: "rate_limited", message: "Too many requests" }), { status: 429, headers: { "Retry-After": String(retry), "Content-Type": "application/json" } });
  const state = service.manager.waitingState(executionId);
  // One answer for "no such wait" and "wrong token": nothing about the execution leaks.
  if (!state?.request.webhook || !state.tokenHash || !sameHash(state.tokenHash, hashResumeToken(token))) {
    return json(404, { code: "not_waiting", message: "Nothing waits for this URL" });
  }
  // A form page resumes only through its form (/form-waiting), which checks the fields.
  if (state.request.form) return json(404, { code: "not_waiting", message: "Nothing waits for this URL" });
  const method = request.method.toUpperCase();
  const allowed = state.request.webhook.method.toUpperCase();
  if (allowed !== "ALL" && allowed !== method) return json(405, { code: "method_not_allowed", message: `${method} is not allowed here` });
  let body: unknown;
  try {
    body = await readBody(request);
  } catch {
    return json(413, { code: "payload_too_large", message: "The request body is too large" });
  }
  const url = new URL(request.url);
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    if (!/^(authorization|cookie|x-api-key)$/i.test(key)) headers[key.toLowerCase()] = value;
  });
  const started = service.manager.resume(executionId, { items: [{ json: { headers, params: {}, query: Object.fromEntries(url.searchParams), body: body as never } }] });
  if (!started) return json(409, { code: "not_waiting", message: "The execution was resumed already" });
  if (state.request.webhook.responseMode !== "lastNode") return json(200, { message: "Workflow was resumed" });
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), webhookSyncTimeoutMs()).unref?.());
  const result = await Promise.race([started.result, timeout]);
  if (!result) return json(202, { message: "Workflow was resumed and still runs" });
  return json(200, result.lastNodeOutput?.[0]?.json ?? {});
}
