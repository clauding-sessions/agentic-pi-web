// Changing files inside the file scope: uploads (with their conflict
// strategy), new folders, moves and renames, deletions, and the approval of a
// link that points outside every root (@pi2web/files does the checks).
import {
  UploadPathError,
  approveLinkTarget,
  createDirectory,
  deleteEntry,
  inspectUploadTargets,
  moveEntry,
  prepareUploadDestination,
  replaceFile,
  resolveManagedDirectory,
  validateUploadPaths,
  writeNewFile,
  type ChosenFolders,
  type FileScope,
  type UploadConflictStrategy,
} from "@pi2web/files";
import { ServiceError } from "@pi2web/server";

export interface UploadFile {
  /** The path below the target folder: the file's name, or its place in an uploaded folder. */
  path: string;
  bytes: () => Promise<Uint8Array>;
}

export type UploadResult =
  | { kind: "conflict"; conflicts: string[]; nonReplaceable: string[] }
  | { kind: "done"; uploaded: string[]; skipped: string[]; errors: { name: string; error: string }[] };

export class FileWriteService {
  readonly #scope: FileScope;
  readonly #chosen: ChosenFolders;

  constructor(scope: FileScope, chosen: ChosenFolders) {
    this.#scope = scope;
    this.#chosen = chosen;
  }

  /** The link at `linkPath` may be followed; its target becomes a file root. */
  async allowLink(linkPath: string, expectedTarget: string): Promise<string> {
    const approval = await approveLinkTarget(this.#scope, linkPath, expectedTarget);
    if (!approval.alreadyAllowed) await this.#chosen.add(approval.target);
    return approval.target;
  }

  createFolder(parent: string, name: string): Promise<string> {
    return createDirectory(this.#scope, parent, name);
  }

  move(entry: string, destination: string, name: string): Promise<string> {
    return moveEntry(this.#scope, entry, destination, name);
  }

  delete(entry: string): Promise<void> {
    return deleteEntry(this.#scope, entry);
  }

  /** Which of `paths` already exist in `folder`, before an upload asks how to handle them. */
  async checkUpload(folder: string, paths: string[]) {
    const directory = await resolveManagedDirectory(this.#scope, folder);
    checkUploadPaths(paths);
    return inspectUploadTargets(directory, paths);
  }

  /**
   * Writes the files into `folder`. With the strategy `error`, existing
   * files stop the upload before anything is written; otherwise each file
   * is skipped or replaced, and a file that fails is reported, not fatal.
   */
  async upload(folder: string, files: UploadFile[], strategy: UploadConflictStrategy): Promise<UploadResult> {
    const directory = await resolveManagedDirectory(this.#scope, folder);
    const paths = files.map((file) => file.path);
    checkUploadPaths(paths);
    const inspection = inspectUploadTargets(directory, paths);
    if (strategy === "error" && inspection.conflicts.length > 0) {
      return { kind: "conflict", conflicts: inspection.conflicts, nonReplaceable: inspection.nonReplaceable };
    }
    const conflicts = new Set(inspection.conflicts);
    const nonReplaceable = new Set(inspection.nonReplaceable);
    const uploaded: string[] = [];
    const skipped: string[] = [];
    const errors: { name: string; error: string }[] = [];
    for (const file of files) {
      if (conflicts.has(file.path) && strategy === "skip") {
        skipped.push(file.path);
        continue;
      }
      if (nonReplaceable.has(file.path)) {
        errors.push({ name: file.path, error: "Cannot replace a folder or link" });
        continue;
      }
      try {
        const destination = prepareUploadDestination(directory, file.path);
        if (conflicts.has(file.path)) await replaceFile(destination, await file.bytes());
        else await writeNewFile(destination, await file.bytes());
        uploaded.push(file.path);
      } catch (error) {
        // Short reasons only: an errno message carries the server's absolute path.
        errors.push({ name: file.path, error: uploadError(error) });
      }
    }
    return { kind: "done", uploaded, skipped, errors };
  }
}

function checkUploadPaths(paths: string[]): void {
  const invalid = validateUploadPaths(paths);
  if (invalid) throw new ServiceError("invalid", invalid);
}

function uploadError(error: unknown): string {
  if (error instanceof UploadPathError) return error.message;
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "EEXIST") return "Already exists";
  if (code === "EACCES" || code === "EPERM") return "Permission denied";
  if (code === "ENOSPC") return "Disk full";
  return "Could not write the file";
}
