// What the debug panel reads (components/DebugPanel.tsx): the page's own state each second, the poll of
// `GET /api/agent/debug` and the shape check of its answer. Every reference to the page's tracked stream
// objects stays here, so the component never names them. Nothing here opens, renews or reconnects anything.

import type {
  DebugClientSession,
  DebugPageVisibility,
  DebugRunningPoll,
  DebugSnapshotResponse,
  DebugTrackedEventSource,
} from "@/lib/debug/debug-types";
import { listTrackedEventSources, readHttpProtocol, readPageVisibility, readRunningPoll } from "@/lib/debug/page-debug";
import { isRecord } from "@pi2web/shared/is-record";


/** The page's own state is read this often while the panel is open. */
export const DEBUG_TICK_MS = 1000;

/** The server is asked this often while the panel is open and the page visible. */
export const DEBUG_POLL_MS = 2000;

/** A poll with no answer by then is given up: with HTTP/1.1 that is a sign every connection is taken. */
export const DEBUG_POLL_TIMEOUT_MS = 5000;

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNumberOrNull(value: unknown): boolean {
  return value === null || isNumber(value);
}

function isSummary(value: unknown): boolean {
  return isRecord(value)
    && typeof value.sessionId === "string"
    && typeof value.state === "string"
    && isNumber(value.eventStreams)
    && isNumberOrNull(value.nextIdleCheckAt);
}

function isDetail(value: unknown): boolean {
  if (!isRecord(value) || typeof value.sessionId !== "string") return false;
  const wrapper = value.wrapper;
  const subagents = value.subagents;
  const mcp = value.mcp;
  return (wrapper === null || (isRecord(wrapper) && typeof wrapper.state === "string" && isRecord(wrapper.run) && isRecord(wrapper.idle)))
    && (value.lifecycle === null || isRecord(value.lifecycle))
    && (value.providers === null || Array.isArray(value.providers))
    && Array.isArray(value.eventStreams)
    && isRecord(subagents) && Array.isArray(subagents.runs) && Array.isArray(subagents.notifications)
    && (mcp === null || (isRecord(mcp) && Array.isArray(mcp.servers)));
}

function isServerGlobal(value: unknown): boolean {
  return isRecord(value)
    && isNumber(value.startedAt)
    && isRecord(value.wrappers)
    && isRecord(value.eventStreams) && isNumber(value.sseTotal) && Array.isArray(value.pages);
}

/** Whether an answer has the shape the panel renders; anything else is reported, never rendered. */
export function isDebugSnapshotResponse(value: unknown): value is DebugSnapshotResponse {
  return isRecord(value)
    && isNumber(value.now)
    && isServerGlobal(value.server)
    && Array.isArray(value.sessions) && value.sessions.every(isSummary)
    && (value.session === null || isDetail(value.session));
}

/** What the page knows about itself at one tick of the panel. */
export interface DebugPageReading {
  /** The browser's clock when it was read: the panel's "now" for the page's own times. */
  at: number;
  client: DebugClientSession | null;
  /** The chat's reader threw (a chat from before a hot reload): nothing is known of its stream. */
  clientFailed: boolean;
  sources: DebugTrackedEventSource[];
  visibility: DebugPageVisibility | null;
  protocol: string | null;
  runningPoll: DebugRunningPoll | null;
  /** The panel's own request waiting for an answer since then. */
  pollInFlightSince: number | null;
}

function attempt<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

/** The chat's snapshot, or null when it has none or its reader throws. */
export function readClientSession(reader: (() => DebugClientSession) | null): { client: DebugClientSession | null; failed: boolean } {
  if (!reader) return { client: null, failed: false };
  try {
    return { client: reader() ?? null, failed: false };
  } catch {
    return { client: null, failed: true };
  }
}

/** Reads the page: each source on its own, so one that throws costs only its own rows. */
export function readDebugPage(
  reader: (() => DebugClientSession) | null,
  pollInFlightSince: number | null,
  now = Date.now(),
): DebugPageReading {
  const { client, failed } = readClientSession(reader);
  return {
    at: now,
    client,
    clientFailed: failed,
    sources: attempt(listTrackedEventSources, []),
    visibility: attempt<DebugPageVisibility | null>(readPageVisibility, null),
    protocol: attempt(readHttpProtocol, null),
    runningPoll: attempt<DebugRunningPoll | null>(readRunningPoll, null),
    pollInFlightSince,
  };
}

/** The session the panel asks about: the chat's own id (a fresh composer's), else the selection. */
export function debugTargetSessionId(client: DebugClientSession | null, selectedSessionId: string | null): string | null {
  return client?.sessionId ?? selectedSessionId;
}

export interface DebugPollFailure {
  kind: "timeout" | "http" | "network" | "invalid";
  status: number | null;
  at: number;
}

export interface DebugServerReading {
  /** The session the last answered request asked about. */
  sessionId: string | null;
  /** The last good answer about that session (kept through a failed poll). */
  reply: DebugSnapshotResponse | null;
  /** The browser's clock when `reply` arrived. */
  receivedAt: number | null;
  roundTripMs: number | null;
  /** The last poll's failure; null once one is answered again. */
  failure: DebugPollFailure | null;
  requests: number;
  failures: number;
  /** Polls failed in a row, whatever session they asked about; 0 once one is answered. */
  consecutiveFailures: number;
}

export const EMPTY_DEBUG_SERVER_READING: DebugServerReading = {
  sessionId: null,
  reply: null,
  receivedAt: null,
  roundTripMs: null,
  failure: null,
  requests: 0,
  failures: 0,
  consecutiveFailures: 0,
};

interface ResponseLike {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export interface DebugPollerOptions {
  /** Asks the server about `sessionId` (lib/api/debug.ts in the panel). */
  request(sessionId: string | null, signal: AbortSignal): Promise<ResponseLike>;
  /** The session to ask about now. */
  sessionId(): string | null;
  isVisible(): boolean;
  /** Called with every finished poll, never after dispose() nor for a session the panel left. */
  onReading(reading: DebugServerReading): void;
  now?(): number;
  setTimeout?(callback: () => void, ms: number): unknown;
  clearTimeout?(handle: unknown): void;
}

export interface DebugPoller {
  /** Asks the server, unless the page is hidden or a request about the same session is under way. */
  poll(): void;
  /** Asks again at once when the session changed since the last request. */
  sync(): void;
  inFlightSince(): number | null;
  /** Aborts the request under way; nothing is reported afterwards. */
  dispose(): void;
}

/**
 * The panel's poll of `GET /api/agent/debug`: one request at a time, given up after
 * DEBUG_POLL_TIMEOUT_MS (a controller and a timer: no AbortSignal.timeout on Safari 16.2), aborted
 * when the session changes and when the panel closes. The route reads registries only, so asking
 * resumes no session and moves no idle timer.
 */
export function createDebugPoller(options: DebugPollerOptions): DebugPoller {
  const now = options.now ?? (() => Date.now());
  const startTimer = options.setTimeout ?? ((callback: () => void, ms: number) => setTimeout(callback, ms));
  const stopTimer = options.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let disposed = false;
  let inFlight: { sessionId: string | null; controller: AbortController; startedAt: number } | null = null;
  // The session the last request asked about; undefined before the first one.
  let askedFor: string | null | undefined;
  let reading = EMPTY_DEBUG_SERVER_READING;

  const run = async (sessionId: string | null) => {
    const controller = new AbortController();
    const request = { sessionId, controller, startedAt: now() };
    inFlight = request;
    askedFor = sessionId;
    let timedOut = false;
    const timer = startTimer(() => {
      timedOut = true;
      controller.abort();
    }, DEBUG_POLL_TIMEOUT_MS);
    let reply: DebugSnapshotResponse | null = null;
    let failure: Omit<DebugPollFailure, "at"> | null = null;
    try {
      const response = await options.request(sessionId, controller.signal);
      if (!response.ok) {
        failure = { kind: "http", status: response.status };
      } else {
        let body: unknown = null;
        try {
          body = await response.json();
        } catch (error) {
          if (controller.signal.aborted) throw error;
        }
        if (isDebugSnapshotResponse(body)) reply = body;
        else failure = { kind: "invalid", status: response.status };
      }
    } catch {
      failure = { kind: timedOut ? "timeout" : "network", status: null };
    } finally {
      stopTimer(timer);
      if (inFlight === request) inFlight = null;
    }
    // Aborted for another session or by the panel closing; an answer about a session the panel
    // has left since. Either way nothing reaches it.
    if (disposed || (controller.signal.aborted && !timedOut) || options.sessionId() !== sessionId) return;
    const at = now();
    const sameSession = reading.sessionId === sessionId;
    reading = reply
      ? {
        sessionId,
        reply,
        receivedAt: at,
        roundTripMs: Math.max(0, at - request.startedAt),
        failure: null,
        requests: reading.requests + 1,
        failures: reading.failures,
        consecutiveFailures: 0,
      }
      : {
        sessionId,
        reply: sameSession ? reading.reply : null,
        receivedAt: sameSession ? reading.receivedAt : null,
        roundTripMs: sameSession ? reading.roundTripMs : null,
        failure: { ...(failure ?? { kind: "invalid", status: null }), at },
        requests: reading.requests + 1,
        failures: reading.failures + 1,
        consecutiveFailures: reading.consecutiveFailures + 1,
      };
    options.onReading(reading);
  };

  const poll = () => {
    if (disposed || !options.isVisible()) return;
    const sessionId = options.sessionId();
    if (inFlight) {
      if (inFlight.sessionId === sessionId) return;
      // Its answer would be about a session the panel no longer shows.
      inFlight.controller.abort();
    }
    void run(sessionId);
  };

  return {
    poll,
    sync() {
      if (disposed) return;
      const asked = inFlight ? inFlight.sessionId : askedFor;
      if (asked !== options.sessionId()) poll();
    },
    inFlightSince: () => inFlight?.startedAt ?? null,
    dispose() {
      disposed = true;
      inFlight?.controller.abort();
      inFlight = null;
    },
  };
}
