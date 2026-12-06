// Changes in a remote PC's allowed folders from the orchestrator's file tree
// (T12.4/3, protocol 1.6): new folders, moves and renames, deletes, uploads,
// the `@` menu's files and Git worktrees. The answers are the local routes'
// (modules/files, modules/git) with every path in the remote namespace; the
// runner checks each path and records each change in its audit log.
import { randomUUID } from "node:crypto";
import type { UploadConflictStrategy } from "@pi2web/files";
import { LIMITS, UPLOAD_CHECK_PATHS, type Method, type MethodParams, type MethodResult } from "@pi2web/remote-protocol";
import { ServiceError, type UploadedFile } from "@pi2web/server";
import { buildEntriesFromFiles, filterFileEntries, type FileIndexEntry } from "@pi2web/shared/file-fuzzy";
import { parseRemotePath, remotePath, remoteProjectRoot } from "@pi2web/shared/remote-ids";
import type { RemoteConnections } from "./connections.ts";
import { askDevice, type RemoteTarget } from "./device-ask.ts";

/** The local `@` index's page size (packages/files: INDEX_MAX_FILES) and cache. */
const INDEX_MAX_FILES = 5000;
const INDEX_TTL_MS = 10_000;
const INDEX_CACHE_MAX = 20;

export type RemoteUploadResult =
  | { kind: "conflict"; conflicts: string[]; nonReplaceable: string[] }
  | { kind: "done"; uploaded: string[]; skipped: string[]; errors: { name: string; error: string }[] };

interface IndexEntry {
  files: string[];
  truncated: boolean;
  entries?: FileIndexEntry[];
  expiresAt: number;
}

export class RemoteFiles {
  readonly #connections: RemoteConnections;
  readonly #index = new Map<string, IndexEntry>();

  constructor(connections: RemoteConnections) {
    this.#connections = connections;
  }

  async mkdir(device: RemoteTarget, name: string): Promise<string> {
    const made = await this.#ask(device, "files.mkdir", { parent: device.path, name });
    return remotePath(device.deviceId, made.path);
  }

  /** `destination` is a folder on the same PC: an entry never moves between PCs here. */
  async move(device: RemoteTarget, destination: string, name: string): Promise<string> {
    const to = parseRemotePath(destination);
    if (!to || to.deviceId !== device.deviceId) throw new ServiceError("invalid", "An entry moves only within its remote PC.");
    const moved = await this.#ask(device, "files.move", { path: device.path, destination: to.path, name });
    return remotePath(device.deviceId, moved.path);
  }

  async delete(device: RemoteTarget): Promise<void> {
    await this.#ask(device, "files.delete", { path: device.path });
  }

  /** Which of `paths` exist in the folder already; the runner is asked in batches. */
  async checkUpload(device: RemoteTarget, paths: readonly string[]) {
    const conflicts: string[] = [];
    const nonReplaceable: string[] = [];
    for (let start = 0; start < paths.length; start += UPLOAD_CHECK_PATHS) {
      const batch = paths.slice(start, start + UPLOAD_CHECK_PATHS);
      const found = await this.#ask(device, "files.uploadCheck", { folder: device.path, paths: batch });
      conflicts.push(...found.conflicts);
      nonReplaceable.push(...found.nonReplaceable);
    }
    return { conflicts, nonReplaceable };
  }

  /**
   * The local upload's rules (modules/files): with `error`, existing files stop
   * it before anything is sent; otherwise each is skipped or replaced, and a
   * file that fails is reported, not fatal. Each file goes in chunks.
   */
  async upload(device: RemoteTarget, files: readonly UploadedFile[], strategy: UploadConflictStrategy): Promise<RemoteUploadResult> {
    const inspection = files.length > 0 ? await this.checkUpload(device, files.map((f) => f.path)) : { conflicts: [], nonReplaceable: [] };
    if (strategy === "error" && inspection.conflicts.length > 0) return { kind: "conflict", ...inspection };
    const conflicts = new Set(inspection.conflicts);
    const nonReplaceable = new Set(inspection.nonReplaceable);
    const result = { kind: "done" as const, uploaded: [] as string[], skipped: [] as string[], errors: [] as { name: string; error: string }[] };
    for (const file of files) {
      if (conflicts.has(file.path) && strategy === "skip") result.skipped.push(file.path);
      else if (nonReplaceable.has(file.path)) result.errors.push({ name: file.path, error: "Cannot replace a folder or link" });
      else {
        try {
          await this.#send(device, file.path, await file.bytes(), conflicts.has(file.path));
          result.uploaded.push(file.path);
        } catch (error) {
          // A PC gone or too old stops the upload; the runner's own refusal belongs to the file.
          if (!(error instanceof ServiceError) || error.kind === "unavailable" || error.kind === "upstream") throw error;
          result.errors.push({ name: file.path, error: error.message });
        }
      }
    }
    return result;
  }

  /** The `@` menu: the first files for the page to filter, or the best matches of the whole listing. */
  async fileIndex(device: RemoteTarget, query: string) {
    const listing = await this.#listing(device);
    if (!query) return { files: listing.files.slice(0, INDEX_MAX_FILES), truncated: listing.truncated || listing.files.length > INDEX_MAX_FILES };
    listing.entries ??= buildEntriesFromFiles(listing.files);
    return { matches: filterFileEntries(listing.entries, query) };
  }

  /**
   * The sidebar's listing: the folder's project as the session list groups it
   * (remoteProjectRoot), its worktrees in the allowed folders; the switcher
   * is offered at the top of a checkout, as for a local folder. A remote
   * path is normalized already: it is its own project key.
   */
  async worktrees(device: RemoteTarget) {
    const listed = await this.#ask(device, "worktree.list", { cwd: device.path });
    const named = (path: string) => remotePath(device.deviceId, path);
    const root = remoteProjectRoot(named(device.path));
    return {
      projectRoot: root,
      projectKey: root,
      isGit: listed.isGit,
      isTopLevel: listed.currentPath !== null,
      currentWorktreePath: listed.currentPath === null ? null : named(listed.currentPath),
      worktrees: listed.worktrees.map((w) => ({ ...w, path: named(w.path) })),
    };
  }

  async addWorktree(device: RemoteTarget, branch: string) {
    const created = await this.#ask(device, "worktree.add", { cwd: device.path, branch });
    return { path: remotePath(device.deviceId, created.path), branch: created.branch };
  }

  /** A worktree with changes is refused as on the orchestrator (`code: "dirty"`) unless `force`. */
  async removeWorktree(device: RemoteTarget, path: string, force: boolean): Promise<void> {
    const worktree = parseRemotePath(path);
    if (!worktree || worktree.deviceId !== device.deviceId) throw new ServiceError("invalid", "Invalid remote path.");
    try {
      await this.#ask(device, "worktree.remove", { cwd: device.path, path: worktree.path, force });
    } catch (error) {
      // Removing, git refuses with a conflict only for changes in the worktree.
      if (error instanceof ServiceError && error.kind === "conflict" && !force) throw new ServiceError("conflict", "The worktree has changes", { code: "dirty", dirty: true });
      throw error;
    }
  }

  /** One file in chunks under a fresh upload id; the runner puts it in place with the last one. */
  async #send(device: RemoteTarget, path: string, bytes: Uint8Array, replace: boolean): Promise<void> {
    const uploadId = randomUUID();
    let offset = 0;
    do {
      const chunk = bytes.subarray(offset, offset + LIMITS.readChunkBytes);
      const last = offset + chunk.length >= bytes.length;
      await this.#ask(device, "files.upload", { folder: device.path, path, uploadId, offset, data: Buffer.from(chunk).toString("base64"), last, replace });
      offset += chunk.length;
    } while (offset < bytes.length);
  }

  /** Kept 10 s per folder, as the local index: the menu asks on every open and searches on every key. */
  async #listing(device: RemoteTarget): Promise<IndexEntry> {
    const key = `${device.deviceId}\0${device.path}`;
    const now = Date.now();
    const cached = this.#index.get(key);
    if (cached && cached.expiresAt > now) return cached;
    const listed = await this.#ask(device, "files.index", { cwd: device.path });
    for (const [k, entry] of this.#index) if (entry.expiresAt <= now) this.#index.delete(k);
    if (this.#index.size >= INDEX_CACHE_MAX) this.#index.clear();
    const entry: IndexEntry = { files: listed.files, truncated: listed.truncated, expiresAt: now + INDEX_TTL_MS };
    this.#index.set(key, entry);
    return entry;
  }

  #ask<M extends Method>(device: RemoteTarget, method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
    return askDevice(this.#connections, device, method, params);
  }
}
