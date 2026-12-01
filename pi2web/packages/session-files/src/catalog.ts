// The session list as the sidebar reads it (Pi Web's `SessionInfo` rows):
// scanned rows with their project, their relation to another session and a
// first message short enough for a label. A built list is reused for 30
// seconds unless something changed it (`invalidate()`, or a session file that
// another pi process created or deleted); `version` tells the page to reload.
import { skillExpansionToCommand } from "@pi2web/shared/slash-display";
import { sessionReferencesAsMentions } from "@pi2web/shared/session-reference-block";
import { join, resolve } from "node:path";
import { sessionsDir, type SessionDirConfig } from "./files.ts";
import { projectIdentityKey, resolveProject, type ProjectInfo } from "./project.ts";
import type { RelationMeta, ScannedSession } from "./scan-rules.ts";
import { SessionScanner } from "./scanner.ts";

export interface SessionInfo {
  path: string;
  id: string;
  cwd: string;
  name?: string;
  created: string;
  modified: string;
  messageCount: number;
  firstMessage: string;
  parentSessionId?: string;
  relation?:
    | { kind: "fork"; originSessionId?: string }
    | { kind: "subagent"; parentSessionId: string; profile: string; description: string; status: string }
    | { kind: "side"; parentSessionId: string }
    | ({ kind: "workflow" } & NonNullable<RelationMeta["workflowRun"]>);
  projectRoot?: string;
  projectKey?: string;
  branch?: string;
  isWorktree?: boolean;
  transient?: boolean;
  detailsPending?: boolean;
}

/** A row's first message is a label, never the whole prompt (a pasted document made rows of 300 KB). */
const FIRST_MESSAGE_MAX = 500;
const LIST_TTL_MS = 30_000;

export function catalogFirstMessage(text: string): string {
  const display = skillExpansionToCommand(text) ?? sessionReferencesAsMentions(text);
  if (display.length <= FIRST_MESSAGE_MAX) return display;
  const last = display.charCodeAt(FIRST_MESSAGE_MAX - 1);
  return display.slice(0, last >= 0xd800 && last <= 0xdbff ? FIRST_MESSAGE_MAX - 1 : FIRST_MESSAGE_MAX);
}

function relationOf(scanned: ScannedSession, originSessionId: string | undefined): SessionInfo["relation"] {
  const { subagent, side, workflowRun } = scanned.meta ?? {};
  // A subagent or side chat names its parent in its own metadata; only a header link makes a fork.
  if (scanned.parentSessionPath && subagent) return { kind: "subagent", ...subagent };
  if (scanned.parentSessionPath && side) return { kind: "side", ...side };
  if (scanned.parentSessionPath) return { kind: "fork", ...(originSessionId ? { originSessionId } : {}) };
  if (workflowRun) return { kind: "workflow", ...workflowRun };
  return undefined;
}

export function withProject(session: SessionInfo, project: ProjectInfo | undefined): SessionInfo {
  const projectRoot = project?.projectRoot ?? session.cwd;
  return {
    ...session,
    projectRoot,
    projectKey: projectIdentityKey(projectRoot),
    ...(project?.branch ? { branch: project.branch } : {}),
    ...(project?.isWorktree ? { isWorktree: true } : {}),
  };
}

export async function toSessionInfos(scanned: ScannedSession[]): Promise<SessionInfo[]> {
  const idByPath = new Map(scanned.map((s) => [resolve(s.path), s.id]));
  const projects = new Map<string, ProjectInfo>();
  await Promise.all([...new Set(scanned.map((s) => s.cwd).filter(Boolean))].map(async (cwd) => projects.set(cwd, await resolveProject(cwd))));
  return scanned.map((s) => {
    const originSessionId = s.parentSessionPath ? idByPath.get(resolve(s.parentSessionPath)) : undefined;
    const relation = relationOf(s, originSessionId);
    const pending = s.detailsPending === true;
    return withProject(
      {
        path: s.path,
        id: s.id,
        cwd: s.cwd,
        ...(s.name ? { name: s.name } : {}),
        created: s.created.toISOString(),
        modified: s.modified.toISOString(),
        messageCount: s.messageCount,
        // A pending row has no first message yet; "(no messages)" would be wrong.
        firstMessage: pending && !s.firstMessage ? "" : catalogFirstMessage(s.firstMessage || "(no messages)"),
        ...(originSessionId ? { parentSessionId: originSessionId } : {}),
        ...(relation ? { relation } : {}),
        transient: false,
        ...(pending ? { detailsPending: true } : {}),
      },
      projects.get(s.cwd),
    );
  });
}

export class SessionCatalog {
  private readonly scanner: SessionScanner;
  private readonly dir: () => Promise<string>;
  private generation = 0;
  private cached: { data: SessionInfo[]; at: number; generation: number } | undefined;
  private loading: { promise: Promise<SessionInfo[]>; generation: number } | undefined;
  private readonly pathById = new Map<string, string>();

  /** `dir`: pi's session directory, asked each time (pi's settings may move it). */
  constructor(dir: () => Promise<string>, indexPath?: string) {
    this.dir = dir;
    this.scanner = new SessionScanner(indexPath);
  }

  /** Bumped by every change the list should show; the page reloads it when it moves. */
  get version(): number {
    return this.generation;
  }

  invalidate(): void {
    this.generation++;
  }

  /** Bumps the version when another process created or deleted a session file. */
  async checkMembership(): Promise<void> {
    if (await this.scanner.membershipChanged(await this.dir()).catch(() => false)) this.invalidate();
  }

  /** The full list; `allowStale` answers from the last build while a new one runs. */
  async list(options: { force?: boolean; allowStale?: boolean } = {}): Promise<SessionInfo[]> {
    if (options.force) this.invalidate();
    const generation = this.generation;
    const cached = this.cached;
    if (cached && cached.generation === generation && Date.now() - cached.at < LIST_TTL_MS) return cached.data;
    if (options.allowStale && cached) {
      void this.list().catch(() => undefined);
      return cached.data;
    }
    if (this.loading?.generation === generation) return this.loading.promise;
    const promise = (async () => {
      const data = await toSessionInfos(await this.scanner.list(await this.dir()));
      for (const row of data) this.pathById.set(row.id, row.path);
      if (this.generation !== generation) return this.list();
      this.cached = { data, at: Date.now(), generation };
      return data;
    })().finally(() => {
      if (this.loading?.promise === promise) this.loading = undefined;
    });
    this.loading = { promise, generation };
    return promise;
  }

  /** Header and stat for changed files: the first paint does not wait for every transcript. */
  async summaries(): Promise<SessionInfo[]> {
    return toSessionInfos(await this.scanner.list(await this.dir(), { deferDetails: true }));
  }

  /** One file's row, read now. */
  async row(path: string): Promise<SessionInfo | null> {
    const scanned = await this.scanner.scanOne(path);
    return scanned ? ((await toSessionInfos([scanned]))[0] ?? null) : null;
  }

  /** The file the last list knew for an id (a hint; callers check the header). */
  knownPath(id: string): string | undefined {
    return this.pathById.get(id);
  }

  flush(): Promise<void> {
    return this.scanner.flush();
  }
}

/** What a shared catalog needs from the server: where pi keeps sessions, and when they change. */
export interface CatalogHost {
  config: SessionDirConfig & { stateDir: string };
  processes: {
    onStart(listener: (proc: { client: { onEvent(listener: (event: { type: string }) => void): unknown } }) => void): unknown;
    onExit(listener: () => void): unknown;
  };
}

const sharedCatalogs = new WeakMap<object, SessionCatalog>();

/**
 * The one catalog of a server (`host` is its context): the sessions module
 * lists it, the files module takes its folders as the allowed ones. Two
 * catalogs would scan twice and write the same index file.
 */
export function sharedCatalog(host: CatalogHost): SessionCatalog {
  const existing = sharedCatalogs.get(host);
  if (existing) return existing;
  const catalog = new SessionCatalog(() => sessionsDir(host.config), join(host.config.stateDir, "session-index.json"));
  // What changes the list: a run that ended (count, first message), a rename, a session that started or stopped.
  host.processes.onStart((proc) => {
    catalog.invalidate();
    proc.client.onEvent((event) => {
      if (event.type === "agent_end" || event.type === "session_info_changed") catalog.invalidate();
    });
  });
  host.processes.onExit(() => catalog.invalidate());
  sharedCatalogs.set(host, catalog);
  return catalog;
}
