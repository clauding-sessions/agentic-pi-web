// Client-side helper for POST /api/agent/[id].
//
// Every /api/agent/[id] route returns one of:
//   { success: true, data: <result> }
//   { error: string }              (non-2xx)
//
// Call sites previously repeated the same 5-line fetch block 13× in
// hooks/useAgentSession.ts. This helper collapses that down to one line.

import type { SessionLeaseReply } from "../agent-session/agent-event-connection";
import { missingCwdFromBody } from "@pi2web/shared/missing-cwd";
import type { ExtensionStatusItem, ExtensionWidgetItem } from "@/lib/extensions/extension-ui-types";
import { errorText, jsonRequest, readOkJson, seg } from "./http";
import type { SessionSandboxChoice } from "../settings/sandbox";

/** A session's live state, as GET /api/agent/[id] answers it. */
export interface AgentStateResponse {
  model?: { provider: string; id: string };
  contextUsage?: { percent: number | null; contextWindow: number; tokens: number | null } | null;
  /** Active time over the live wrapper's entries (the snapshot carries the same field). */
  totalActiveMs?: number;
  systemPrompt?: string;
  thinkingLevel?: string;
  isStreaming?: boolean;
  isPromptRunning?: boolean;
  isBashRunning?: boolean;
  isCompacting?: boolean;
  autoCompactionEnabled?: boolean;
  extensionStatuses?: ExtensionStatusItem[];
  extensionWidgets?: ExtensionWidgetItem[];
  queuedMessages?: { steering?: string[]; followUp?: string[] } | null;
}

/** GET /api/agent/[id]: whether pi runs the session, and its state while it does. */
export interface AgentStatusReply {
  running?: boolean;
  state?: AgentStateResponse;
}

export class AgentCommandError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    public readonly accepted?: boolean,
    /** The session's folder, when the refusal is that it no longer exists (#1422). */
    public readonly missingCwd?: string,
  ) {
    super(message);
    this.name = "AgentCommandError";
  }
}

/**
 * A command refused for an extension's error that pi's runner already reported as an
 * `extension_error` event (a `user_bash` handler that threw): the page shows that event's
 * notice, so the refusal adds none.
 */
export const EXTENSION_REPORTED_CODE = "extension_reported";

export function isPromptRejectedError(error: unknown): error is AgentCommandError {
  return error instanceof AgentCommandError
    && error.code === "prompt_rejected"
    && error.accepted === false;
}

/**
 * GET /api/agent/[id] without the system prompt, for status reads: the usage read after each
 * reply and on every stream connect, the settle and reconcile polls. None of them shows the
 * prompt, and it is nearly all of the reply (context files, skills, tool notes: hundreds of KB
 * in a large project), fetched again after every model call (#1302).
 */
/** Where a user-run bash command's whole output is read; `&download=1` streams it as a file. */
export function bashOutputUrl(sessionId: string, path: string): string {
  return `/api/agent/${seg(sessionId)}/bash-output?${new URLSearchParams({ path })}`;
}

/**
 * A user-run bash command's whole output, kept in a file when the transcript
 * holds only its tail. 413: too large to show inline; the download streams it.
 */
export async function readBashOutput(sessionId: string, path: string): Promise<{ ok: true; output: string } | { ok: false; status: number }> {
  const response = await fetch(bashOutputUrl(sessionId, path));
  const data = await response.json().catch(() => null) as { success?: boolean; data?: { output?: string } } | null;
  return data?.success ? { ok: true, output: data.data?.output ?? "" } : { ok: false, status: response.status };
}

export function agentStatusUrl(sessionId: string): string {
  return `/api/agent/${encodeURIComponent(sessionId)}?systemPrompt=0`;
}

export async function sendAgentCommand<T = unknown>(
  sessionId: string,
  command: Record<string, unknown>,
  options?: { signal?: AbortSignal },
): Promise<T> {
  const res = await fetch(`/api/agent/${encodeURIComponent(sessionId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(command),
    signal: options?.signal,
  });
  const body = (await res.json().catch(() => ({}))) as {
    success?: boolean;
    data?: T;
    error?: string;
    code?: string;
    accepted?: boolean;
  };
  if (!res.ok || body.error) {
    throw new AgentCommandError(
      body.error ?? `HTTP ${res.status}`,
      res.status,
      body.code,
      body.accepted,
      missingCwdFromBody(body) ?? undefined,
    );
  }
  return body.data as T;
}

/** The session's live status without the system prompt (agentStatusUrl). */
export async function readAgentStatus(sessionId: string): Promise<AgentStatusReply> {
  return readOkJson<AgentStatusReply>(await fetch(agentStatusUrl(sessionId)));
}

/** The session's live state with the system prompt. */
export async function readAgentState(sessionId: string): Promise<AgentStatusReply> {
  return readOkJson<AgentStatusReply>(await fetch(`/api/agent/${seg(sessionId)}`));
}

/** The session's event stream; `holder` is the page's id, so the server counts each page's streams. */
export function openAgentEvents(sessionId: string, holder: string): EventSource {
  return new EventSource(`/api/agent/${seg(sessionId)}/events?holder=${seg(holder)}`);
}

/** What `POST /api/agent/new` starts a session with. */
export interface NewSessionRequest {
  cwd: string | null;
  type: "ensure_session";
  toolNames?: string[];
  sandbox?: SessionSandboxChoice;
  provider?: string;
  modelId?: string;
  thinkingLevel?: string;
}

export interface NewSessionReply {
  sessionId: string;
  model?: { provider: string; modelId: string } | null;
  thinkingLevel?: string;
}

/**
 * Starts a session. A refusal carries the server's reason; one for a project
 * folder that no longer exists is an AgentCommandError naming the folder.
 */
export async function startNewSession(request: NewSessionRequest): Promise<NewSessionReply> {
  const res = await fetch("/api/agent/new", jsonRequest("POST", request));
  if (!res.ok) {
    const body = await res.json().catch(() => null) as unknown;
    const message = errorText(body) ?? `HTTP ${res.status}`;
    const cwdGone = missingCwdFromBody(body);
    throw cwdGone ? new AgentCommandError(message, res.status, undefined, undefined, cwdGone) : new Error(message);
  }
  return await res.json() as NewSessionReply;
}

/**
 * Renews the session's idle timer. The status is kept for the Debug panel;
 * the reply is null for a refusal or a body that is no JSON.
 */
export async function renewSessionLease(sessionId: string, signal: AbortSignal): Promise<{ status: number; reply: SessionLeaseReply | null }> {
  const response = await fetch(`/api/agent/${seg(sessionId)}/lease`, { method: "POST", cache: "no-store", signal });
  return { status: response.status, reply: response.ok ? await response.json() as SessionLeaseReply : null };
}

/** GET /api/agent/running: which sessions run or wait, and the server's clock. */
export interface RunningSessions {
  sessionListVersion: number;
  runningSessionIds?: string[];
  awaitingInputSessionIds?: string[];
  remoteDisconnectedSessionIds?: string[];
  completionNotificationSuppressedSessionIds?: string[];
  subagentsActiveSessionIds?: string[];
  sessionUiStateRevision?: number | null;
  serverNow?: number;
}

/** The status for the Debug panel; the reply null when refused. */
export async function readRunningSessions(signal: AbortSignal): Promise<{ status: number; reply: RunningSessions | null }> {
  const res = await fetch("/api/agent/running", { cache: "no-store", signal });
  return { status: res.status, reply: res.ok ? await res.json() as RunningSessions : null };
}
