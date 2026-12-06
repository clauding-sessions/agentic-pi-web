// The session list the sidebar shows: pi's files, the paired PCs' sessions,
// and sessions pi runs before their file is written; the running and waiting
// sessions; and the search through the sessions' contents.
import { SEARCH_MAX_RESULTS, projectIdentityKey, resolveProject, searchSessionContents, withProject, type SessionCatalog, type SessionInfo, type SessionSearchResponse } from "@pi2web/session-files";
import type { RemoteSessionRow, ServerContext } from "@pi2web/server";
import { remoteProjectRoot } from "@pi2web/shared/remote-ids";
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

  /** This machine's sessions and, at the same time, the paired PCs' (T12.4/13): the newest hits first, at most as many as here. */
  async search(rawQuery: string, signal: AbortSignal): Promise<SessionSearchResponse> {
    const query = rawQuery.trim();
    // The last list is enough to search: a rebuild costs more than a session created a moment ago is worth.
    const sessions = query ? await this.#catalog.list({ allowStale: true }) : [];
    const remote = query && this.#ctx.remote ? this.#ctx.remote.searchSessions(query, signal).catch(() => ({ results: [], truncated: true })) : undefined;
    const local = await searchSessionContents(sessions, query, signal);
    if (!remote) return local;
    const fromPcs = await remote;
    if (fromPcs.results.length === 0) return { ...local, truncated: local.truncated || fromPcs.truncated };
    const results = [...local.results, ...fromPcs.results.map(({ session, ...hit }) => ({ ...hit, session: this.#remoteRow(session) }))]
      .sort((a, b) => b.session.modified.localeCompare(a.session.modified));
    return { results: results.slice(0, SEARCH_MAX_RESULTS), truncated: local.truncated || fromPcs.truncated || results.length > SEARCH_MAX_RESULTS };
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

  /** The paired PCs' sessions as rows; their project is their folder, or the repository of a worktree Pi2Web made (remoteProjectRoot). */
  async #remoteRows(): Promise<SessionInfo[]> {
    const rows = await (this.#ctx.remote?.listSessions() ?? Promise.resolve([] as RemoteSessionRow[])).catch(() => []);
    return rows.map((row) => this.#remoteRow(row));
  }

  #remoteRow(row: RemoteSessionRow): SessionInfo {
    const root = remoteProjectRoot(row.cwd);
    return { ...row, path: "", projectRoot: root, projectKey: projectIdentityKey(root), transient: false };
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
          const root = remoteProjectRoot(p.cwd);
          return { ...row, projectRoot: root, projectKey: projectIdentityKey(root), remote: { deviceId, deviceName, online: connected } };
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
