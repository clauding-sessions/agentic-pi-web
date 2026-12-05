// The issues the debug panel lists, worst first, and the one-line verdict above them.

import type { DebugSessionDetail } from "@/lib/debug-types";
import { MCP_SESSION_STATE_KEYS } from "@/components/mcp-config-helpers";
import type { Translate } from "@/lib/i18n/types";
import {
  DEBUG_EXTENSIONS_KEYS,
  DEBUG_LEASE_OUTCOME_KEYS,
  DEBUG_POLL_FAILURE_KEYS,
  DEBUG_SOURCE_KIND_KEYS,
  DEBUG_STREAM_ERROR_KEYS,
  DEBUG_STREAM_STATE_KEYS,
  formatAgo,
  formatCountdown,
  formatDebugDuration,
  translateDebugCode,
} from "./format";
import { DEBUG_POLL_MS, type DebugPageReading, type DebugServerReading } from "./poller";
import {
  debugHolderLabel,
  type DebugTitleOf,
  type DebugTone,
  freshnessTone,
  HTTP1_CONNECTIONS,
  joinParts,
  sourceDisplayLabel,
  streamFreshness,
} from "./display";

export interface DebugIssue {
  id:
    | "poll" | "reader" | "runningPoll" | "pool" | "source" | "stream" | "streamSilent" | "noServerStream"
    | "dropped" | "lease" | "extensions" | "provider" | "mcp";
  tone: "warning" | "error";
  text: string;
}

export interface DebugIssueInput {
  page: DebugPageReading;
  server: DebugServerReading;
  /** The answer's session, only when it is the one the panel shows. */
  detail: DebugSessionDetail | null;
  t: Translate;
  titleOf?: DebugTitleOf;
}

/**
 * Every fault the panel sees, one sentence each, errors first and then warnings, each tone in the
 * order below. Notable states (awaiting input, running, closing, a stream let go while hidden) are
 * not faults: they show in place. The page's own times are on the browser's clock throughout.
 */
export function debugIssues({ page, server, detail, t, titleOf }: DebugIssueInput): DebugIssue[] {
  const now = page.at;
  const issues: DebugIssue[] = [];
  const add = (id: DebugIssue["id"], tone: DebugIssue["tone"], parts: (string | null | false | undefined)[]) => {
    issues.push({ id, tone, text: joinParts(parts) });
  };

  const failure = server.failure;
  if (failure) {
    add("poll", failure.kind === "timeout" ? "warning" : "error", [
      t(DEBUG_POLL_FAILURE_KEYS[failure.kind], { status: failure.status ?? "?" }),
      formatAgo(now - failure.at, t),
    ]);
  } else if (page.pollInFlightSince !== null && now - page.pollInFlightSince >= DEBUG_POLL_MS) {
    // A slow answer is the first sign of a starved connection pool; said before it times out.
    add("poll", "warning", [t("debug.poll.inFlight", { time: formatDebugDuration(now - page.pollInFlightSince, t) })]);
  }

  if (page.clientFailed) add("reader", "error", [t("debug.stream.readerFailed")]);

  const running = page.runningPoll?.last ?? null;
  if (running?.outcome === "error") {
    add("runningPoll", "warning", [
      t("debug.page.runningPoll"),
      t("debug.page.poll.error"),
      running.httpStatus !== null && `HTTP ${running.httpStatus}`,
      formatAgo(now - running.at, t),
    ]);
  }

  // Only open sources: one retrying (the server down, say) holds no connection between attempts.
  const count = page.sources.filter((source) => source.state === "open").length;
  if (page.protocol === "http/1.1" && count >= HTTP1_CONNECTIONS - 1) {
    add("pool", count >= HTTP1_CONNECTIONS ? "error" : "warning", [t("debug.issue.pool", { count })]);
  }

  const client = page.client;
  const connection = client?.connection ?? null;
  const chatId = connection?.sessionId ?? null;
  for (const source of page.sources) {
    if (source.state !== "connecting" || source.errors === 0) continue;
    // The chat's own stream has its own lines below.
    if (source.kind === "agent" && chatId !== null && source.label === chatId) continue;
    add("source", "warning", [
      t(DEBUG_SOURCE_KIND_KEYS[source.kind]),
      sourceDisplayLabel(source, titleOf),
      t("debug.page.source.connecting"),
      t("debug.page.sourceCounts", { opens: source.opens, errors: source.errors }),
    ]);
  }

  if (connection) {
    const retryDue = connection.retryDueAt !== null && t("debug.stream.retryDue", { time: formatCountdown(connection.retryDueAt - now, t) });
    const lastError = connection.lastError;
    // Only while it still matters: a stream that connected again is fine, and so is one closed on
    // purpose after the error (released while hidden, deselected). A retry never stamps a close.
    if (lastError && connection.state !== "connected" && !(connection.lastClose && connection.lastClose.at >= lastError.at)) {
      add("stream", "error", [
        translateDebugCode(lastError.reason, DEBUG_STREAM_ERROR_KEYS, t),
        lastError.message,
        formatAgo(now - lastError.at, t),
        retryDue,
      ]);
    } else if (connection.state === "retrying") {
      add("stream", "warning", [t(DEBUG_STREAM_STATE_KEYS.retrying), retryDue]);
    }
    const freshness = streamFreshness(connection, now);
    const tone = freshness ? freshnessTone(freshness.ageMs, freshness.staleAfterMs) : "dim";
    if (freshness && tone !== "dim") add("streamSilent", tone, [`${t("debug.stream.lastData")} ${formatAgo(freshness.ageMs, t)}`]);
  }

  // Cross-checks with the server: only about what the page had before the answer's request left.
  const myHolder = client?.pageId ?? null;
  const requestStartedAt = server.receivedAt !== null ? server.receivedAt - (server.roundTripMs ?? 0) : null;
  if (
    detail && myHolder && connection && requestStartedAt !== null
    && connection.state === "connected"
    && connection.sessionId === detail.sessionId
    && connection.connectedAt !== null && connection.connectedAt < requestStartedAt
    && !detail.eventStreams.some((stream) => stream.holder === myHolder)
  ) {
    add("noServerStream", "warning", [t("debug.issue.noServerStream")]);
  }
  for (const stream of detail?.eventStreams ?? []) {
    if (stream.droppedEvents > 0) {
      add("dropped", "warning", [debugHolderLabel(stream.holder, myHolder, t), t("debug.server.dropped", { count: stream.droppedEvents })]);
    }
  }

  const lease = client?.lease ?? null;
  if (lease) {
    const last = lease.last;
    if (lease.inFlightSince !== null && now - lease.inFlightSince >= DEBUG_POLL_MS) {
      add("lease", "warning", [t("debug.section.lease"), t("debug.lease.inFlight", { time: formatDebugDuration(now - lease.inFlightSince, t) })]);
    } else if (last?.outcome === "error") {
      add("lease", "error", [
        t("debug.section.lease"),
        t(DEBUG_LEASE_OUTCOME_KEYS.error),
        last.httpStatus !== null && `HTTP ${last.httpStatus}`,
        formatAgo(now - last.at, t),
      ]);
    } else if (last?.outcome === "unanswered") {
      add("lease", "warning", [t("debug.section.lease"), t(DEBUG_LEASE_OUTCOME_KEYS.unanswered), formatAgo(now - last.at, t)]);
    }
  }

  const wrapper = detail?.wrapper ?? null;
  if (wrapper && !wrapper.stale && wrapper.extensions === "failed") {
    add("extensions", "error", [t("debug.server.extensions"), t(DEBUG_EXTENSIONS_KEYS.failed)]);
  }
  for (const provider of detail?.providers ?? []) {
    if (provider.active === "error") add("provider", "error", [provider.name, t("debug.server.providerError")]);
  }
  for (const mcpServer of detail?.mcp?.servers ?? []) {
    if (mcpServer.hasError || mcpServer.state === "failed" || mcpServer.state === "conflict") {
      add("mcp", "error", [`MCP ${mcpServer.name}`, translateDebugCode(mcpServer.state, MCP_SESSION_STATE_KEYS, t)]);
    }
  }

  // Array.prototype.sort is stable: each tone keeps the order above.
  return issues.sort((a, b) => Number(b.tone === "error") - Number(a.tone === "error"));
}

export interface DebugVerdict {
  kind: "reading" | "hidden" | "issues" | "waiting" | "ok";
  tone: DebugTone;
  count: number;
}

/** The header's one word: OK, the number of issues, or why there is nothing to judge yet. */
export function debugVerdict(page: DebugPageReading | null, server: DebugServerReading, issues: readonly DebugIssue[]): DebugVerdict {
  if (page === null) return { kind: "reading", tone: "dim", count: 0 };
  if (page.visibility?.state === "hidden") return { kind: "hidden", tone: "dim", count: 0 };
  if (issues.length > 0) {
    return { kind: "issues", tone: issues.some((issue) => issue.tone === "error") ? "error" : "warning", count: issues.length };
  }
  if (server.receivedAt === null) return { kind: "waiting", tone: "dim", count: 0 };
  return { kind: "ok", tone: "ok", count: 0 };
}
