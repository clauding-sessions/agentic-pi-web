// Folders the user chose to work in: one picked as a new session's folder, a
// worktree, a link target allowed in the explorer. Pi Web kept them in memory
// until a restart; here they last (S7 decision, 2026-12-01). `file-roots.json`
// in Pi2Web's state directory, 0600, replaced atomically; a broken or foreign
// file counts as empty and is overwritten only by the next choice. At most
// MAX_FOLDERS, the longest unused dropped first.
import { constants } from "node:fs";
import { mkdir, open, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { hasParentSegment } from "./paths.ts";

export const MAX_FOLDERS = 500;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_PATH_LENGTH = 4096;

const instances = new Map<string, ChosenFolders>();

function validFolder(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_PATH_LENGTH && isAbsolute(value) && !value.includes("\0") && !hasParentSegment(value);
}

async function readFolders(path: string): Promise<string[]> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return [];
    const parsed: unknown = JSON.parse(await handle.readFile("utf8"));
    const folders = typeof parsed === "object" && parsed !== null && "folders" in parsed ? parsed.folders : undefined;
    return Array.isArray(folders) ? folders.filter(validFolder).slice(-MAX_FOLDERS) : [];
  } catch {
    return [];
  } finally {
    await handle?.close();
  }
}

export class ChosenFolders {
  private readonly path: string;
  private loaded: Promise<string[]> | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  /** One instance per state directory, so every module sees the same list. */
  static at(stateDir: string): ChosenFolders {
    let store = instances.get(stateDir);
    if (!store) {
      store = new ChosenFolders(join(stateDir, "file-roots.json"));
      instances.set(stateDir, store);
    }
    return store;
  }

  constructor(path: string) {
    this.path = path;
  }

  list(): Promise<string[]> {
    this.loaded ??= readFolders(this.path);
    return this.loaded.then((folders) => [...folders]);
  }

  /** Adds (or refreshes) `folder`; the caller has checked it is an existing directory. */
  add(folder: string): Promise<void> {
    if (!validFolder(folder)) return Promise.reject(new Error("not an absolute folder"));
    return this.write((current) => [...current.filter((f) => f !== folder), folder]);
  }

  /** Adds the folders not in the list yet; writes nothing when all are (a listing repeated on every visit). */
  async addMissing(folders: readonly string[]): Promise<void> {
    const known = new Set(await this.list());
    const missing = [...new Set(folders.filter((f) => validFolder(f) && !known.has(f)))];
    if (missing.length > 0) await this.write((current) => [...current.filter((f) => !missing.includes(f)), ...missing]);
  }

  private write(change: (current: string[]) => string[]): Promise<void> {
    const run = this.queue.then(async () => {
      const next = change(await this.list()).slice(-MAX_FOLDERS);
      this.loaded = Promise.resolve(next);
      await mkdir(join(this.path, ".."), { recursive: true, mode: 0o700 });
      const tmp = `${this.path}.${process.pid}.tmp`;
      await writeFile(tmp, `${JSON.stringify({ version: 1, folders: next }, null, 2)}\n`, { mode: 0o600 });
      await rename(tmp, this.path);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
