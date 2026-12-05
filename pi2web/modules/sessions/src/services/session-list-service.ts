// The session list the sidebar shows: pi's files, the paired PCs' sessions,
// and sessions pi runs before their file is written; the running and waiting
// sessions; and the search through the sessions' contents.
import { projectIdentityKey, resolveProject, searchSessionContents, withProject, type SessionCatalog, type SessionInfo } from "@pi2web/session-files";
import type { RemoteSessionRow, ServerContext } from "@pi2web/server";
import type { UiStateStore } from "../models/ui-state-store.ts";

export class SessionListService {
  readonly #ctx: ServerContext;
  readonly #catalog: SessionCatalog;
  readonly #store: UiStateStore;

  constructor(ctx: ServerContext, catalog: SessionCatalog, store: UiStateStore) {
    this.#ctx = ctx;
    this.#catalog = catalog;
    this.#store = store;
  }

  /** Every session, newest first, with the list's version read before the scan: a change during it still asks for a later refresh. */
  async list(options: { force: boolean; summary: boolean }) {
    const sessionListVersion = this.#catalog.version;
    const [local, remote] = await Promise.all([options.summary ? this.#catalog.summaries() : this.#catalog.list({ force: options.force }), this.#remoteRows()]);
    const listed = [...local, ...remote];
    const sessions = [...(await this.#unsaved(listed)), ...this.#settleSubagents(listed)].sort((a, b) => b.modified.localeCompare(a.modified));
    return { sessions, sessionListVersion, ...this.#running() };
  }

  /** What the sidebar polls: the list's version, running and waiting sessions, the pins' revision, the server's clock. */
  async runningSnapshot() {
    // Sessions another pi process created or deleted move the version too.
    void this.#catalog.checkMembership();
    return {
      sessionListVersion: this.#catalog.version,
      ...this.#running(),
      subagentsActiveSessionIds: [...new Set(this.#ctx.processes.activeSubagents().map((run) => run.parentSessionId))],
      // The sidebar reloads pins and archive when another tab or device changed them.
      sessionUiStateRevision: await this.#store.revision(),
      serverNow: Date.now(),
    };
  }

  async search(rawQuery: string, signal: AbortSignal) {
    const query = rawQuery.trim();
    // The last list is enough to search: a rebuild costs more than a session created a moment ago is worth.
    const sessions = query ? await this.#catalog.list({ allowStale: true }) : [];
    return searchSessionContents(sessions, query, signal);
  }

  #running() {
    const sessions = this.#ctx.processes.sessions();
    return {
      runningSessionIds: sessions.filter((p) => p.running || p.compacting).map((p) => p.sessionId),
      awaitingInputSessionIds: sessions.filter((p) => p.dialogs.size > 0).map((p) => p.sessionId),
      completionNotificationSuppressedSessionIds: [] as string[],
      // A remote session whose PC is out of reach: pi works on there (PLAN §7.9), the row says so.
      remoteDisconnectedSessionIds: sessions.filter((p) => p.remote && !p.remote.connected).map((p) => p.sessionId),
    };
  }

  /** The paired PCs' sessions as rows; their project is their folder (Git and worktrees of a remote PC are not resolved here). */
  async #remoteRows(): Promise<SessionInfo[]> {
    const rows = await (this.#ctx.remote?.listSessions() ?? Promise.resolve([] as RemoteSessionRow[])).catch(() => []);
    return rows.map((row) => ({ ...row, path: "", projectRoot: row.cwd, projectKey: projectIdentityKey(row.cwd), transient: false }));
  }

  /** Sessions pi runs whose file is not written yet (a new session before its first reply). */
  async #unsaved(listed: SessionInfo[]): Promise<SessionInfo[]> {
    const known = new Set(listed.map((s) => s.id));
    const now = new Date().toISOString();
    return Promise.all(
      this.#ctx.processes
        .sessions()
        .filter((p) => !known.has(p.sessionId))
        .map(async (p) => {
          const row: SessionInfo = { path: p.sessionFile ?? "", id: p.sessionId, cwd: p.cwd, created: now, modified: now, messageCount: 0, firstMessage: "", transient: true };
          if (!p.remote) return withProject(row, await resolveProject(p.cwd));
          const { deviceId, deviceName, connected } = p.remote;
          return { ...row, projectRoot: p.cwd, projectKey: projectIdentityKey(p.cwd), remote: { deviceId, deviceName, online: connected } };
        }),
    );
  }

  /** A child whose file says queued or running but that no run will finish any more (a restart cut it off) reads `interrupted`, per answer: no cache keeps it. */
  #settleSubagents(listed: SessionInfo[]): SessionInfo[] {
    const live = new Set(this.#ctx.processes.activeSubagents().map((run) => run.sessionId));
    return listed.map((s) =>
      s.relation?.kind === "subagent" && (s.relation.status === "running" || s.relation.status === "queued") && !live.has(s.id)
        ? { ...s, relation: { ...s.relation, status: "interrupted" } }
        : s,
    );
  }
}
