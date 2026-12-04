// Binary data of items (01 §3): files under workflow-data/<execution>/<id> with a
// sidecar of their metadata; small ones (< 64 KB) also travel inline as Base64. At most 100 MB
// per execution (`item_limit_exceeded`). Pruning removes an execution's folder with it.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { WorkflowError } from "../errors.ts";
import type { BinaryRef } from "../types.ts";

export const INLINE_BINARY_BYTES = 64 * 1024;
export const MAX_BINARY_BYTES_PER_EXECUTION = 100 * 1024 * 1024;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** `<execution>.<random>`: a retry finds the files of the execution that made them. */
const BINARY_ID_PATTERN = /^([A-Za-z0-9_-]{1,64})\.([A-Za-z0-9_-]{8,32})$/;

const MIME_BY_EXTENSION: Record<string, string> = {
  ".txt": "text/plain", ".csv": "text/csv", ".tsv": "text/tab-separated-values", ".json": "application/json",
  ".html": "text/html", ".htm": "text/html", ".md": "text/markdown", ".xml": "application/xml", ".ics": "text/calendar",
  ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".zip": "application/zip", ".gz": "application/gzip",
  ".js": "text/javascript", ".ts": "text/plain", ".py": "text/x-python", ".yaml": "text/yaml", ".yml": "text/yaml",
};

export function mimeTypeOf(fileName: string | undefined, fallback = "application/octet-stream"): string {
  return (fileName && MIME_BY_EXTENSION[extname(fileName).toLowerCase()]) || fallback;
}

export class BinaryStore {
  private readonly used = new Map<string, number>();

  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  dir(executionId: string): string {
    if (!ID_PATTERN.test(executionId)) throw new WorkflowError("invalid_parameter", "Invalid execution id");
    return join(this.root, executionId);
  }

  write(executionId: string, data: Buffer, meta: { fileName?: string; mimeType?: string; directory?: string } = {}): BinaryRef {
    const total = (this.used.get(executionId) ?? 0) + data.length;
    if (total > MAX_BINARY_BYTES_PER_EXECUTION) {
      throw new WorkflowError("item_limit_exceeded", `Binary data of this execution exceeds ${MAX_BINARY_BYTES_PER_EXECUTION / 1024 / 1024} MB`);
    }
    this.used.set(executionId, total);
    const id = `${executionId}.${randomBytes(12).toString("base64url")}`;
    const dir = this.dir(executionId);
    mkdirSync(dir, { recursive: true });
    const fileName = meta.fileName?.split(/[\\/]/).pop() || undefined;
    const ref: BinaryRef = {
      id,
      ...(fileName ? { fileName } : {}),
      mimeType: meta.mimeType || mimeTypeOf(fileName),
      fileSize: data.length,
      ...(fileName && extname(fileName) ? { fileExtension: extname(fileName).slice(1).toLowerCase() } : {}),
      ...(meta.directory ? { directory: meta.directory } : {}),
      ...(data.length < INLINE_BINARY_BYTES ? { data: data.toString("base64") } : {}),
    };
    writeFileSync(join(dir, id), data);
    const { data: _inline, ...sidecar } = ref;
    void _inline;
    writeFileSync(join(dir, `${id}.json`), JSON.stringify(sidecar));
    return ref;
  }

  /** The bytes of a reference: inline data, else the file of this execution. */
  read(executionId: string, ref: Pick<BinaryRef, "id" | "data">): Buffer {
    if (ref.data !== undefined) return Buffer.from(ref.data, "base64");
    const match = BINARY_ID_PATTERN.exec(ref.id);
    if (!match) throw new WorkflowError("invalid_parameter", "Invalid binary id");
    void executionId;
    const path = join(this.dir(match[1] ?? ""), ref.id);
    if (!existsSync(path)) throw new WorkflowError("binary_not_found", "The binary data no longer exists (pruned?)");
    return readFileSync(path);
  }

  /** For the download route: the file and its metadata. */
  file(id: string): { path: string; meta: BinaryRef; size: number } | undefined {
    const match = BINARY_ID_PATTERN.exec(id);
    if (!match) return undefined;
    const path = join(this.dir(match[1] ?? ""), id);
    if (!existsSync(path)) return undefined;
    let meta: BinaryRef;
    try {
      meta = JSON.parse(readFileSync(`${path}.json`, "utf8")) as BinaryRef;
    } catch {
      meta = { id, mimeType: "application/octet-stream", fileSize: statSync(path).size };
    }
    return { path, meta, size: statSync(path).size };
  }

  remove(executionId: string): void {
    this.used.delete(executionId);
    rmSync(this.dir(executionId), { recursive: true, force: true });
  }

  forget(executionId: string): void {
    this.used.delete(executionId);
  }
}
