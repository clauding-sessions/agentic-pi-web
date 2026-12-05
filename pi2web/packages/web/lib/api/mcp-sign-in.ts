// Requests to `/api/mcp/sign-in` for Settings › MCP's sign-in panel
// (components/McpSignIn.tsx): start or join a flow, poll it, paste the address
// the browser landed on, cancel. The flow itself runs on the server.
import type { McpServerRef, McpSignInFlowInfo } from "@pi2web/shared/mcp-api-responses";
import { requestMcpJson, withinDeadline, type FetchLike, type McpActionFailure } from "./mcp";

/** How long one sign-in request may take; the flow runs on the server meanwhile, whatever the panel does. */
export const MCP_SIGN_IN_REQUEST_TIMEOUT_MS = 15_000;

// ---------------------------------------------------------------------------
// Where a run goes after each answer
// ---------------------------------------------------------------------------

export type McpSignInRequestResult = { ok: true; data: McpSignInFlowInfo } | { ok: false; error: McpActionFailure };

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

function isFlowInfo(value: unknown): value is McpSignInFlowInfo {
  if (value === null || typeof value !== "object") return false;
  const flow = value as Partial<McpSignInFlowInfo>;
  return typeof flow.flowId === "string" && typeof flow.phase === "string" && typeof flow.name === "string"
    && (flow.scope === "global" || flow.scope === "project") && typeof flow.expiresInMs === "number";
}

async function requestSignIn(url: string, init: RequestInit, fetchImpl: FetchLike, signal: AbortSignal): Promise<McpSignInRequestResult> {
  return requestMcpJson(url, { ...init, signal }, fetchImpl, (data) => (isFlowInfo(data) ? data : undefined));
}

function signInRequest(
  url: string,
  init: RequestInit,
  fetchImpl: FetchLike,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  options: { abortAtDeadline?: boolean } = {},
): Promise<McpSignInRequestResult> {
  const method = init.method ?? "GET";
  return withinDeadline<McpSignInRequestResult>(
    (deadlineSignal) => requestSignIn(url, init, fetchImpl, deadlineSignal),
    () => ({ ok: false, error: { error: `${method} ${url} did not answer within ${timeoutMs} ms`, timedOut: true } }),
    timeoutMs,
    signal,
    options,
  );
}

function flowUrl(flowId: string): string {
  return `/api/mcp/sign-in/${encodeURIComponent(flowId)}`;
}

/**
 * Starts signing in to a server, which the route reads from its file, or
 * joins the sign-in under way for its URL. `cwd` is the panel's project, sent
 * only when the listing covers one, as for Test. The route answers at once;
 * the flow runs on the server whatever the panel does next. At `timeoutMs` it
 * answers `timedOut` and leaves the request running, as Test does, so a
 * route that read its request's signal could not stop a start that was only
 * slow to answer; only `signal` aborts it. Polls, pastes and cancels are
 * aborted at their deadline: their routes do their work at once, and an
 * aborted request undoes none of it.
 */
export function postMcpSignIn(
  server: McpServerRef,
  cwd: string | null,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  signal?: AbortSignal,
  timeoutMs: number = MCP_SIGN_IN_REQUEST_TIMEOUT_MS,
): Promise<McpSignInRequestResult> {
  return signInRequest("/api/mcp/sign-in", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scope: server.scope, name: server.name, ...(cwd ? { cwd } : {}) }),
  }, fetchImpl, signal, timeoutMs, { abortAtDeadline: false });
}

/** Where a sign-in stands; aborting the poll changes nothing on the server. */
export function getMcpSignIn(
  flowId: string,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  signal?: AbortSignal,
  timeoutMs: number = MCP_SIGN_IN_REQUEST_TIMEOUT_MS,
): Promise<McpSignInRequestResult> {
  return signInRequest(flowUrl(flowId), {}, fetchImpl, signal, timeoutMs);
}

/** Hands the server the address the browser landed on; a refused one leaves the sign-in waiting. */
export function pasteMcpSignIn(
  flowId: string,
  redirectUrl: string,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  signal?: AbortSignal,
  timeoutMs: number = MCP_SIGN_IN_REQUEST_TIMEOUT_MS,
): Promise<McpSignInRequestResult> {
  return signInRequest(flowUrl(flowId), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ redirectUrl }),
  }, fetchImpl, signal, timeoutMs);
}

/** Cancels a sign-in. */
export function cancelMcpSignInFlow(
  flowId: string,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  signal?: AbortSignal,
  timeoutMs: number = MCP_SIGN_IN_REQUEST_TIMEOUT_MS,
): Promise<McpSignInRequestResult> {
  return signInRequest(flowUrl(flowId), { method: "DELETE" }, fetchImpl, signal, timeoutMs);
}
