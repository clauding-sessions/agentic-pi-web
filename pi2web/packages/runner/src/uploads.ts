// Uploads from the orchestrator's file tree into an allowed folder (1.6,
// T12.4/3): a file comes in chunks, in order, into a private staging folder
// beside its place, and appears only with its last chunk: new (never over
// whatever appeared meanwhile) or replacing a regular file. The checks are the
// local upload's (@pi2web/files): the folder is a managed one, the path a
// valid upload path, its folders made one segment at a time. An upload left
// unfinished is removed after a while.
import { constants, copyFileSync, lstatSync, renameSync } from "node:fs";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { FileError, MAX_UPLOAD_TOTAL_BYTES, UploadPathError, prepareUploadDestination, resolveManagedDirectory, validateUploadPaths, type FileScope } from "@pi2web/files";
import type { MethodParams } from "@pi2web/remote-protocol";
import { RequestError } from "./control-error.ts";

/** An upload with no chunk for this long is dropped. */
const IDLE_MS = 2 * 60_000;
const MAX_OPEN = 16;

interface Open {
  folder: string;
  path: string;
  staging: string;
  file: string;
  next: number;
  timer: NodeJS.Timeout;
}

export class Uploads {
  private readonly scope: FileScope;
  private readonly open = new Map<string, Open>();

  constructor(scope: FileScope) {
    this.scope = scope;
  }

  /** One chunk; the file's place when this was its last one. */
  async chunk(params: MethodParams<"files.upload">): Promise<string | undefined> {
    const { uploadId, offset, folder, path } = params;
    let upload = this.open.get(uploadId);
    if (!upload) {
      if (offset !== 0) throw new RequestError("invalid_params", "The upload is unknown or expired.");
      upload = await this.start(uploadId, folder, path);
    }
    if (upload.folder !== folder || upload.path !== path || upload.next !== offset) {
      await this.drop(uploadId);
      throw new RequestError("invalid_params", "The upload's chunks are out of order.");
    }
    const bytes = Buffer.from(params.data, "base64");
    if (offset + bytes.length > MAX_UPLOAD_TOTAL_BYTES) {
      await this.drop(uploadId);
      throw new RequestError("invalid_params", "Uploads must total 100MB or less.");
    }
    await appendFile(upload.file, bytes);
    upload.next += bytes.length;
    upload.timer.refresh();
    if (!params.last) return undefined;
    try {
      return await this.finish(upload, params.replace);
    } finally {
      await this.drop(uploadId);
    }
  }

  close(): void {
    for (const id of [...this.open.keys()]) void this.drop(id);
  }

  private async start(uploadId: string, folder: string, path: string): Promise<Open> {
    if (this.open.size >= MAX_OPEN) throw new RequestError("busy", "Too many uploads at once.");
    const directory = await this.managed(folder);
    const invalid = validateUploadPaths([path]);
    if (invalid) throw new RequestError("invalid_params", invalid);
    const staging = await mkdtemp(join(directory, ".pi2web-upload-"));
    const upload: Open = { folder, path, staging, file: join(staging, "upload"), next: 0, timer: setTimeout(() => void this.drop(uploadId), IDLE_MS).unref() };
    await appendFile(upload.file, Buffer.alloc(0), { mode: 0o644 });
    this.open.set(uploadId, upload);
    return upload;
  }

  /** The staged file to its place: its folders are made now, and the place is checked with nothing awaited before the rename. */
  private async finish(upload: Open, replace: boolean): Promise<string> {
    const directory = await this.managed(upload.folder);
    let destination: string;
    try {
      destination = prepareUploadDestination(directory, upload.path);
      if (replace) {
        if (!lstatSync(destination).isFile()) throw new UploadPathError("Cannot replace a folder or link");
        renameSync(upload.file, destination);
      } else {
        // COPYFILE_EXCL: never over a file or link that appeared since the check.
        copyFileSync(upload.file, destination, constants.COPYFILE_EXCL);
      }
    } catch (error) {
      if (error instanceof UploadPathError) throw new RequestError("invalid_params", error.message);
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") throw new RequestError("conflict", "Already exists");
      if (code === "ENOENT") throw new RequestError("not_found", "Not found");
      throw new RequestError("failed", code === "ENOSPC" ? "Disk full" : "Could not write the file");
    }
    return destination;
  }

  /** A folder the tree manages: in the allowed folders, links resolved, not protected. */
  private async managed(folder: string): Promise<string> {
    const directory = await resolveManagedDirectory(this.scope, folder);
    if (await this.scope.deniedReal(directory)) throw new FileError(403, "Access denied");
    return directory;
  }

  private async drop(uploadId: string): Promise<void> {
    const upload = this.open.get(uploadId);
    if (!upload) return;
    this.open.delete(uploadId);
    clearTimeout(upload.timer);
    await rm(upload.staging, { recursive: true, force: true }).catch(() => undefined);
  }
}
