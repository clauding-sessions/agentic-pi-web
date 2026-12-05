// Sessions: the list and search, GET /api/sessions/[id] with its live state,
// pages of its context and a thinking block's text, and rename, delete, fork.
import type { SandboxChoice } from "../sandbox";
import { MAX_SESSION_STATS_IDS, type SessionFileStats, type SessionUsageSummary } from "../session-stats";
import type { SessionSearchResponse } from "../session-search";
import type { AgentMessage, SessionInfo, SessionTreeNode } from "../types";
import type { AgentStateResponse } from "./agent";
import { jsonRequest, readAnswer, readOkJson, seg } from "./http";

export interface SessionContext {
  messages: AgentMessage[];
  entryIds: string[];
  oldestEntryId: string | null;
  hasMore: boolean;
  turnsBefore: number;
  thinkingLevel: string;
  model: { provider: string; modelId: string } | null;
}

export interface SessionData {
  sessionId: string;
  /** The session's row as the list shows it. */
  info?: SessionInfo;
  filePath: string;
  totalActiveMs: number;
  tree: SessionTreeNode[];
  leafId: string | null;
  toolNames?: string[];
  /** The session's sandbox choice when it is on (T8.1). */
  sandbox?: SandboxChoice;
  /** Opaque freshness token for the session view cache (summary tree reads). */
  snapshotRevision?: string | null;
  /** "summary" when `tree` carries the body-free navigation format. */
  treeFormat?: "summary";
  context: SessionContext;
  /** Cumulative usage over ALL session-file entries (incl. compacted history). */
  stats?: SessionFileStats;
  /** True when GET ?force=1 dropped a stale live wrapper and rebuilt from disk. */
  wrapperRebuilt?: boolean;
}

/** The session as the chat view reads it; null when it does not exist (404). */
export async function readSession(sessionId: string, params = new URLSearchParams(), signal?: AbortSignal): Promise<SessionData | null> {
  const res = await fetch(`/api/sessions/${seg(sessionId)}?${params}`, { cache: "no-store", ...(signal ? { signal } : {}) });
  if (res.status === 404) return null;
  return readOkJson<SessionData>(res);
}

/** The live wrapper's state while pi runs the session. */
export async function readSessionState(sessionId: string): Promise<{ running: boolean; state?: AgentStateResponse }> {
  return readOkJson(await fetch(`/api/sessions/${seg(sessionId)}/state`));
}

/** A page of a leaf's context (`leafId`, `tail`, `before`); `leafId` in the answer names the leaf read. */
export async function readSessionContext(sessionId: string, params: URLSearchParams, signal?: AbortSignal): Promise<{ context: SessionContext; leafId?: string | null }> {
  return readOkJson(await fetch(`/api/sessions/${seg(sessionId)}/context?${params}`, signal ? { signal } : undefined));
}

/** GET /api/sessions: every session, and the running sets as the list was read. */
export interface SessionList {
  sessions: SessionInfo[];
  sessionListVersion: number;
  runningSessionIds?: string[];
  awaitingInputSessionIds?: string[];
  remoteDisconnectedSessionIds?: string[];
  completionNotificationSuppressedSessionIds?: string[];
}

/** `summary`: rows without details where the file changed; `force`: scan every file again. */
export async function listSessions(options: { summary?: boolean; force?: boolean } = {}): Promise<SessionList> {
  const url = options.summary ? "/api/sessions?summary=1" : options.force ? "/api/sessions?force=1" : "/api/sessions";
  return readOkJson<SessionList>(await fetch(url, { cache: "no-store" }));
}

/** Renames the session; false when refused. */
export async function renameSession(sessionId: string, name: string): Promise<boolean> {
  return (await fetch(`/api/sessions/${seg(sessionId)}`, jsonRequest("PATCH", { name }))).ok;
}

/** Deletes the session and its subagents; false when refused. */
export async function deleteSession(sessionId: string): Promise<boolean> {
  return (await fetch(`/api/sessions/${seg(sessionId)}`, { method: "DELETE" })).ok;
}

/**
 * Copies the session's current branch into a new session, or with `cwd` the
 * whole session into that folder (its own folder is gone); a refusal says why
 * in `code`.
 */
export async function forkSession(sessionId: string, options: { cwd?: string } = {}) {
  const body = options.cwd ? { cwd: options.cwd } : {};
  return readAnswer<{ sessionId: string; session: SessionInfo }>(await fetch(`/api/sessions/${seg(sessionId)}/fork`, jsonRequest("POST", body)));
}

/** Sessions whose messages match `query`. */
export async function searchSessions(query: string, signal: AbortSignal): Promise<SessionSearchResponse> {
  return readOkJson<SessionSearchResponse>(await fetch(`/api/sessions/search?${new URLSearchParams({ q: query })}`, { signal }));
}

/** The full text of a thinking block the transcript shows shortened. */
export async function readThinking(sessionId: string, entryId: string, blockIndex: number): Promise<string> {
  const response = await fetch(`/api/sessions/${seg(sessionId)}/entries/${seg(entryId)}/thinking?blockIndex=${blockIndex}`);
  const data = await readOkJson<{ thinking?: unknown }>(response);
  if (typeof data.thinking !== "string") throw new Error("Invalid thinking response");
  return data.thinking;
}

/**
 * Every id's usage, read in batches the stats route accepts (#1728): a family
 * past MAX_SESSION_STATS_IDS sent in one request got a 400 and every row lost
 * its numbers. Batches go one after another; null when any of them fails, so
 * rows keep their last numbers rather than half the family dropping out.
 */
export async function readSessionUsage(ids: readonly string[], signal?: AbortSignal): Promise<Record<string, SessionUsageSummary> | null> {
  const stats: Record<string, SessionUsageSummary> = {};
  for (let start = 0; start < ids.length; start += MAX_SESSION_STATS_IDS) {
    const res = await fetch("/api/sessions/stats", jsonRequest("POST", { ids: ids.slice(start, start + MAX_SESSION_STATS_IDS) }, { signal, cache: "no-store" }));
    if (!res.ok) return null;
    const data = await res.json() as { stats?: Record<string, SessionUsageSummary> };
    if (!data.stats) return null;
    Object.assign(stats, data.stats);
  }
  return stats;
}
