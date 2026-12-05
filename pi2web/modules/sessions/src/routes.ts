// The session list, its version and the running sessions, and search. Paths
// and JSON shapes follow the API contract (docs/api-contract.md), so the
// sidebar reads them unchanged. `/api/agent/running` lives here because its
// `sessionListVersion` must be the list's own: the sidebar compares the two.
import { SessionCatalog, projectIdentityKey, resolveProject, searchSessionContents, withProject, type SessionInfo } from "@pi2web/session-files";
import type { RemoteSessionRow } from "@pi2web/server";
import { readQuery, type App, type ServerContext } from "@pi2web/server";
import { ListQuery, SearchQuery } from "./schemas.ts";
import type { UiStateStore } from "./ui-state-store.ts";

export function createCatalog(ctx: ServerContext): SessionCatalog {
  const catalog = SessionCatalog.shared(ctx.config);
  // What changes the list: a run that ended (count, first message), a rename, a session that started or stopped.
  ctx.processes.onStart((proc) => {
    catalog.invalidate();
    proc.client.onEvent((event) => {
      if (event.type === "agent_end" || event.type === "session_info_changed") catalog.invalidate();
    });
  });
  ctx.processes.onExit(() => catalog.invalidate());
  return catalog;
}

export function listRoutes(app: App, ctx: ServerContext, catalog: SessionCatalog, store: UiStateStore): void {
  const running = () => {
    const sessions = ctx.processes.sessions();
    return {
      runningSessionIds: sessions.filter((p) => p.running || p.compacting).map((p) => p.sessionId),
      awaitingInputSessionIds: sessions.filter((p) => p.dialogs.size > 0).map((p) => p.sessionId),
      completionNotificationSuppressedSessionIds: [] as string[],
      // A remote session whose PC is out of reach: pi works on there (PLAN §7.9), the row says so.
      remoteDisconnectedSessionIds: sessions.filter((p) => p.remote && !p.remote.connected).map((p) => p.sessionId),
    };
  };

  /** The paired PCs' sessions as rows; their project is their folder (Git and worktrees of a remote PC are not resolved here). */
  const remoteRows = async (): Promise<SessionInfo[]> => {
    const rows = await (ctx.remote?.listSessions() ?? Promise.resolve([] as RemoteSessionRow[])).catch(() => []);
    return rows.map((row) => ({ ...row, path: "", projectRoot: row.cwd, projectKey: projectIdentityKey(row.cwd), transient: false }));
  };

  /** Sessions pi runs whose file is not written yet (a new session before its first reply). */
  const unsaved = async (listed: SessionInfo[]): Promise<SessionInfo[]> => {
    const known = new Set(listed.map((s) => s.id));
    const now = new Date().toISOString();
    return Promise.all(
      ctx.processes
        .sessions()
        .filter((p) => !known.has(p.sessionId))
        .map(async (p) => {
          const row: SessionInfo = { path: p.sessionFile ?? "", id: p.sessionId, cwd: p.cwd, created: now, modified: now, messageCount: 0, firstMessage: "", transient: true };
          if (!p.remote) return withProject(row, await resolveProject(p.cwd));
          const { deviceId, deviceName, connected } = p.remote;
          return { ...row, projectRoot: p.cwd, projectKey: projectIdentityKey(p.cwd), remote: { deviceId, deviceName, online: connected } };
        }),
    );
  };

  /** A child whose file says queued or running but that no run will finish any more (a restart cut it off) reads `interrupted`, per answer: no cache keeps it. */
  const settleSubagents = (listed: SessionInfo[]): SessionInfo[] => {
    const live = new Set(ctx.processes.activeSubagents().map((run) => run.sessionId));
    return listed.map((s) =>
      s.relation?.kind === "subagent" && (s.relation.status === "running" || s.relation.status === "queued") && !live.has(s.id)
        ? { ...s, relation: { ...s.relation, status: "interrupted" } }
        : s,
    );
  };

  app.get("/api/agent/running", async (c) => {
    c.header("Cache-Control", "no-store");
    // Sessions another pi process created or deleted move the version too.
    void catalog.checkMembership();
    return c.json({
      sessionListVersion: catalog.version,
      ...running(),
      subagentsActiveSessionIds: [...new Set(ctx.processes.activeSubagents().map((run) => run.parentSessionId))],
      // The sidebar reloads pins and archive when another tab or device changed them.
      sessionUiStateRevision: await store.revision(),
      serverNow: Date.now(),
    });
  });

  app.get("/api/sessions", async (c) => {
    const { force, summary } = readQuery(c, ListQuery);
    // Read before the scan: a change during it still asks for a later refresh.
    const sessionListVersion = catalog.version;
    const [local, remote] = await Promise.all([summary === "1" ? catalog.summaries() : catalog.list({ force: force === "1" }), remoteRows()]);
    const listed = [...local, ...remote];
    const sessions = [...(await unsaved(listed)), ...settleSubagents(listed)].sort((a, b) => b.modified.localeCompare(a.modified));
    c.header("Cache-Control", "no-store");
    return c.json({ sessions, sessionListVersion, ...running() });
  });

  app.get("/api/sessions/search", async (c) => {
    const { q } = readQuery(c, SearchQuery);
    const query = q.trim();
    c.header("Cache-Control", "no-store");
    // The last list is enough to search: a rebuild costs more than a session created a moment ago is worth.
    const sessions = query ? await catalog.list({ allowStale: true }) : [];
    return c.json(await searchSessionContents(sessions, query, c.req.raw.signal));
  });
}
