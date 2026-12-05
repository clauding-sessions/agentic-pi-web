// The Debug panel's read-only snapshot (GET /api/agent/debug): wrappers,
// streams, subagents, MCP, terminals and file watches. The route reads
// registries only, so asking resumes no session and moves no idle timer.

export function debugSnapshotUrl(sessionId: string | null): string {
  return sessionId ? `/api/agent/debug?session=${encodeURIComponent(sessionId)}` : "/api/agent/debug";
}

/** One poll; with no session, the global part only. The panel reads and checks the answer itself. */
export function requestDebugSnapshot(sessionId: string | null, signal: AbortSignal): Promise<Response> {
  return fetch(debugSnapshotUrl(sessionId), { cache: "no-store", signal });
}
