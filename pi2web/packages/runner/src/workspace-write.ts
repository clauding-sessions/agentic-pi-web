// What the orchestrator's UI changes on this PC (protocol 1.6, T12.4/3): new
// folders, moves and renames, deletes and uploads in the file tree, the `@`
// menu's file index, and Git worktrees. Everything stays inside the allowed
// folders with links resolved and the protected folders out (protected.ts),
// by the same checks the orchestrator's own file tree uses (@pi2web/files);
// each change is recorded in the audit log, with its path.
import { realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import {
  FileError,
  FileScope,
  checkListableDirectory,
  createDirectory,
  deleteEntry,
  inspectUploadTargets,
  isWithin,
  moveEntry,
  resolveManagedDirectory,
  validateUploadPaths,
  walkFiles,
} from "@pi2web/files";
import { gitListFiles } from "@pi2web/git";
import { FILE_INDEX_CHARS, WORKSPACE_WRITE_METHODS, type MethodParams, type MethodResult, type WorkspaceWriteMethod } from "@pi2web/remote-protocol";
import type { AuditFields } from "@pi2web/remote-tls";
import { RequestError } from "./control-error.ts";
import { RemoteWorktrees } from "./remote-worktrees.ts";
import { Uploads } from "./uploads.ts";

export const WORKSPACE_WRITE_METHOD_NAMES = Object.keys(WORKSPACE_WRITE_METHODS) as WorkspaceWriteMethod[];

export interface WorkspaceWriteHost {
  folders(): readonly string[];
  /** Folders never reached, even inside an allowed one (protected.ts). */
  protectedFolders?(): readonly string[];
  audit: { record(event: string, fields?: AuditFields): void };
}

export class WorkspaceWriter {
  private readonly host: WorkspaceWriteHost;
  private readonly scope: FileScope;
  private readonly uploads: Uploads;
  private readonly worktrees: RemoteWorktrees;

  constructor(host: WorkspaceWriteHost) {
    this.host = host;
    this.scope = new FileScope(async () => host.folders(), { readOutsideRoots: false, denied: async () => host.protectedFolders?.() ?? [] });
    this.uploads = new Uploads(this.scope);
    this.worktrees = new RemoteWorktrees(this.scope);
  }

  async answer<M extends WorkspaceWriteMethod>(method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
    try {
      return (await this.run(method, params as never)) as MethodResult<M>;
    } catch (error) {
      // The file layer's refusals are short and fixed ("Access denied", "Not found"); paths never go back.
      if (error instanceof FileError) throw new RequestError(fileErrorCode(error.status), error.message);
      throw error;
    }
  }

  close(): void {
    this.uploads.close();
  }

  private async run(method: WorkspaceWriteMethod, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "files.mkdir": {
        const { parent, name } = params as MethodParams<"files.mkdir">;
        await this.notProtected(parent);
        const path = await createDirectory(this.scope, parent, name);
        this.host.audit.record("files.mkdir", { path });
        return { path };
      }
      case "files.move": {
        const { path: source, destination, name } = params as MethodParams<"files.move">;
        await this.notProtected(source);
        await this.notProtected(destination);
        const path = await moveEntry(this.scope, source, destination, name);
        this.host.audit.record("files.move", { from: source, path });
        return { path };
      }
      case "files.delete": {
        const { path } = params as MethodParams<"files.delete">;
        await this.notProtected(path);
        await deleteEntry(this.scope, path);
        this.host.audit.record("files.delete", { path });
        return {};
      }
      case "files.uploadCheck": {
        const { folder, paths } = params as MethodParams<"files.uploadCheck">;
        const directory = await resolveManagedDirectory(this.scope, folder);
        await this.notProtected(directory);
        const invalid = validateUploadPaths(paths);
        if (invalid) throw new RequestError("invalid_params", invalid);
        return inspectUploadTargets(directory, paths);
      }
      case "files.upload": {
        const path = await this.uploads.chunk(params as MethodParams<"files.upload">);
        if (path) this.host.audit.record("files.upload", { path });
        return {};
      }
      case "files.index":
        return this.index(params as MethodParams<"files.index">);
      case "worktree.list":
        return this.worktrees.list(params as MethodParams<"worktree.list">);
      case "worktree.add": {
        const created = await this.worktrees.add(params as MethodParams<"worktree.add">);
        this.host.audit.record("worktree.add", { path: created.path });
        return created;
      }
      case "worktree.remove": {
        const removed = params as MethodParams<"worktree.remove">;
        await this.worktrees.remove(removed);
        this.host.audit.record("worktree.remove", { path: removed.path, force: removed.force });
        return {};
      }
    }
  }

  /** The `@` index: Git's files in a work tree, else a walk; a protected folder's files stay out, the answer fits a control frame. */
  private async index({ cwd }: MethodParams<"files.index">): Promise<MethodResult<"files.index">> {
    await checkListableDirectory(this.scope, cwd);
    const listing = (await gitListFiles(cwd)) ?? (await walkFiles(cwd));
    // The folder itself is no protected one (checked above): only those below it are left out.
    const real = await realpath(cwd);
    const denied = (await this.scope.realDenied()).filter((dir) => isWithin(dir, real)).map((dir) => relative(real, dir));
    const files: string[] = [];
    let chars = 0;
    let truncated = listing.hardTruncated;
    for (const file of listing.files) {
      if (denied.some((dir) => isWithin(join("/", file), join("/", dir)))) continue;
      chars += file.length + 4;
      if (chars > FILE_INDEX_CHARS || files.length >= 50_000) {
        truncated = true;
        break;
      }
      files.push(file);
    }
    return { files, truncated };
  }

  /** A path in a protected folder (lexically or through links) is never changed, though the allowed folder holds it. */
  private async notProtected(path: string): Promise<void> {
    const denied = await this.scope.realDenied();
    if (denied.some((dir) => isWithin(path, dir))) throw new FileError(403, "Access denied");
    const real = await realpath(path).catch(() => undefined);
    if (real !== undefined && denied.some((dir) => isWithin(real, dir))) throw new FileError(403, "Access denied");
  }
}

function fileErrorCode(status: number): "not_found" | "conflict" | "invalid_params" | "not_allowed" {
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 400) return "invalid_params";
  return "not_allowed";
}
