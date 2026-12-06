// What the orchestrator's UI reads of this PC (protocol 1.2, T12.4): the
// session list, a session's file, the file tree, file contents, Git status
// and diffs; since 1.5 the search through the sessions' messages (T12.4/13). Everything stays inside the allowed folders, resolved through
// links (packages/files FileScope with `readOutsideRoots: false`); a session
// counts when its folder is in one. The protected folders (protected.ts: keys,
// pi's credentials) stay out even when an allowed folder holds them. Reads
// come in chunks that fit a control frame. Read only: nothing here writes on the PC.
import { open, realpath } from "node:fs/promises";
import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  FileError,
  FileScope,
  checkListableDirectory,
  checkedAbsolutePath,
  isWithin,
  listDirectory,
  openFileForRead,
  readTextPreviewChunk,
} from "@pi2web/files";
import { getGitFileDiff, getGitStatus, gitHiddenReasons } from "@pi2web/git";
import { LIMITS, SEARCH_RESULTS, type MethodParams, type MethodResult, type RemoteSessionSummary } from "@pi2web/remote-protocol";
import { SessionCatalog, findSessionFile, searchSessionContents, type SessionInfo } from "@pi2web/session-files";
import { RequestError } from "./control-error.ts";

export const WORKSPACE_METHOD_NAMES = ["sessions.list", "session.read", "files.list", "files.text", "files.bytes", "git.status", "git.diff", "sessions.search"] as const;
export type WorkspaceMethod = (typeof WORKSPACE_METHOD_NAMES)[number];

export interface WorkspaceHost {
  folders(): readonly string[];
  sessionsDir(): Promise<string>;
  /** Folders never reached, even inside an allowed one (protected.ts). */
  protectedFolders?(): readonly string[];
}

const cut = (text: string, max: number) => {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
};

export class Workspace {
  private readonly host: WorkspaceHost;
  private readonly scope: FileScope;
  private catalog: SessionCatalog | undefined;

  constructor(host: WorkspaceHost) {
    this.host = host;
    this.scope = new FileScope(async () => host.folders(), { readOutsideRoots: false, denied: async () => host.protectedFolders?.() ?? [] });
  }

  async answer<M extends WorkspaceMethod>(method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
    try {
      return (await this.run(method, params as never)) as MethodResult<M>;
    } catch (error) {
      // The file layer's refusals are short and fixed ("Access denied", "Not found"); paths never go back.
      if (error instanceof FileError) throw new RequestError(error.status === 404 ? "not_found" : "not_allowed", error.message);
      throw error;
    }
  }

  private async run(method: WorkspaceMethod, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "sessions.list":
        return this.sessions();
      case "session.read":
        return this.readSession(params as MethodParams<"session.read">);
      case "files.list":
        return this.list(params as MethodParams<"files.list">);
      case "files.text":
        return this.text(params as MethodParams<"files.text">);
      case "files.bytes":
        return this.bytes(params as MethodParams<"files.bytes">);
      case "git.status":
        return this.gitStatus(params as MethodParams<"git.status">);
      case "git.diff":
        return this.gitDiff(params as MethodParams<"git.diff">);
      case "sessions.search":
        return this.search(params as MethodParams<"sessions.search">);
    }
  }

  /** Whether a session's folder is in an allowed one (links resolved); a folder gone is not. */
  private async inFolders(cwd: string, roots: readonly string[]): Promise<boolean> {
    const real = cwd.startsWith("/") ? await realpath(cwd).catch(() => undefined) : undefined;
    return real !== undefined && roots.some((root) => isWithin(real, root));
  }

  /** pi's sessions in the allowed folders, newest first, up to `max`; `all` counts every session pi has here. */
  private async listed(max: number): Promise<{ sessions: SessionInfo[]; all: number }> {
    this.catalog ??= new SessionCatalog(() => this.host.sessionsDir());
    this.catalog.invalidate();
    const roots = await this.scope.realRoots();
    const listed = (await this.catalog.list({ force: true })).sort((a, b) => b.modified.localeCompare(a.modified));
    const sessions: SessionInfo[] = [];
    for (const session of listed) {
      if (sessions.length >= max) break;
      if (/^[\w.-]{1,128}$/.test(session.id) && (await this.inFolders(session.cwd, roots))) sessions.push(session);
    }
    return { sessions, all: listed.length };
  }

  private async search({ query }: MethodParams<"sessions.search">): Promise<MethodResult<"sessions.search">> {
    // The search takes the newest 500 itself, within 3 s; only what the allowed folders hold is searched.
    const { sessions } = await this.listed(Number.MAX_SAFE_INTEGER);
    const found = await searchSessionContents(sessions, query);
    const results = found.results.slice(0, SEARCH_RESULTS).map((hit) => ({
      sessionId: hit.session.id,
      ...(hit.entryId && hit.entryId.length <= 64 ? { entryId: hit.entryId } : {}),
      blockIndex: Math.min(hit.blockIndex, 100_000),
      ...(hit.titleMatch ? { titleMatch: true } : {}),
      before: cut(hit.before, 400),
      match: cut(hit.match, 400),
      after: cut(hit.after, 400),
    }));
    return { results, truncated: found.truncated || found.results.length > results.length };
  }

  private async sessions(): Promise<MethodResult<"sessions.list">> {
    const { sessions: listed, all } = await this.listed(LIMITS.sessionList);
    const sessions: RemoteSessionSummary[] = [];
    for (const session of listed) {
      sessions.push({
        sessionId: session.id,
        cwd: session.cwd,
        ...(session.name ? { name: cut(session.name, 200) } : {}),
        created: session.created,
        modified: session.modified,
        messageCount: session.messageCount,
        firstMessage: cut(session.firstMessage, 200),
        ...(session.parentSessionId && /^[\w.-]{1,128}$/.test(session.parentSessionId) ? { parentSessionId: session.parentSessionId } : {}),
      });
    }
    return { sessions, truncated: sessions.length < all && sessions.length >= LIMITS.sessionList };
  }

  private async readSession({ sessionId, offset }: MethodParams<"session.read">): Promise<MethodResult<"session.read">> {
    const file = await findSessionFile(await this.host.sessionsDir(), sessionId);
    if (!file || !file.cwd || !(await this.inFolders(file.cwd, await this.scope.realRoots()))) throw new RequestError("not_found", "No such session in the allowed folders.");
    const handle = await open(file.path, "r");
    try {
      const { size } = await handle.stat();
      const length = Math.max(0, Math.min(LIMITS.readChunkBytes, size - offset));
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      return { data: buffer.subarray(0, bytesRead).toString("base64"), size, eof: offset + bytesRead >= size };
    } finally {
      await handle.close();
    }
  }

  private async list({ path, hidden }: MethodParams<"files.list">): Promise<MethodResult<"files.list">> {
    await checkListableDirectory(this.scope, path);
    const listed = await listDirectory(path, { showHidden: hidden, hiddenReasons: gitHiddenReasons, realRoots: await this.scope.realRoots() });
    // A folder link that leads out of the allowed folders is left out, its target too; so is a protected folder.
    const denied = await this.scope.realDenied();
    const inside: typeof listed = [];
    for (const entry of listed) {
      if (entry.outsideLinkTarget !== undefined) continue;
      const real = denied.length > 0 ? await realpath(join(path, entry.name)).catch(() => undefined) : undefined;
      if (real !== undefined && denied.some((dir) => isWithin(real, dir))) continue;
      inside.push(entry);
    }
    const entries = inside.slice(0, LIMITS.listEntries).map(({ name, isDir, size, modified, hidden: reason }) => ({ name, isDir, size, modified, ...(reason ? { hidden: reason } : {}) }));
    return { entries, truncated: inside.length > entries.length };
  }

  private async text({ path, offset }: MethodParams<"files.text">): Promise<MethodResult<"files.text">> {
    const { handle, info } = await openFileForRead(this.scope, path);
    try {
      if (offset > info.size) throw new RequestError("invalid_params", "Invalid offset.");
      const chunk = await readTextPreviewChunk(handle, info.size, offset);
      return { ...chunk, size: info.size, mtime: info.mtime.toISOString() };
    } finally {
      await handle.close();
    }
  }

  private async bytes({ path, offset }: MethodParams<"files.bytes">): Promise<MethodResult<"files.bytes">> {
    const { handle, info } = await openFileForRead(this.scope, path);
    try {
      const length = Math.max(0, Math.min(LIMITS.readChunkBytes, info.size - offset));
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      return { data: buffer.subarray(0, bytesRead).toString("base64"), size: info.size, mtime: info.mtime.toISOString(), eof: offset + bytesRead >= info.size };
    } finally {
      await handle.close();
    }
  }

  private async gitStatus({ cwd }: MethodParams<"git.status">): Promise<MethodResult<"git.status">> {
    await checkListableDirectory(this.scope, checkedAbsolutePath(cwd));
    const status = await getGitStatus(cwd);
    const roots = await this.scope.realRoots();
    // The repository may reach above the allowed folder: only what lies inside goes back.
    const denied = await this.scope.realDenied();
    const files = status.files.filter((file) => roots.some((root) => isWithin(file.filePath, root)) && !denied.some((dir) => isWithin(file.filePath, dir))).slice(0, LIMITS.listEntries);
    const root = status.repositoryRoot && roots.some((r) => isWithin(status.repositoryRoot as string, r)) ? status.repositoryRoot : null;
    return { ...status, repositoryRoot: root, files };
  }

  private async gitDiff({ cwd, path }: MethodParams<"git.diff">): Promise<MethodResult<"git.diff">> {
    await checkListableDirectory(this.scope, checkedAbsolutePath(cwd));
    await this.checkDiffPath(path);
    const diff = await getGitFileDiff(cwd, path);
    return diff.patch !== undefined && diff.patch.length > LIMITS.readChunkBytes ? { ...diff, patch: cut(diff.patch, LIMITS.readChunkBytes) } : diff;
  }

  /** A diffed file may be gone (a deletion): its nearest existing entry decides. */
  private async checkDiffPath(filePath: string): Promise<void> {
    let candidate = checkedAbsolutePath(filePath);
    for (;;) {
      try {
        await lstat(candidate);
        if (await this.scope.allows(candidate)) return;
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") break;
      }
      if (dirname(candidate) === candidate) break;
      candidate = dirname(candidate);
    }
    throw new RequestError("not_allowed", "Access denied");
  }
}
