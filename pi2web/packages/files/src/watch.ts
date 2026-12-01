// A file's changes for the open viewer (from Pi Web's watch stream): the
// folder is watched, events for other names are skipped, and an event that
// changed nothing (some platforms report reads) is not passed on.
import { statSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";

export interface FileChange {
  mtime: string;
  size: number;
}

/** Watches `filePath` (which may not exist yet); returns the function that stops it. */
export function watchFile(filePath: string, onChange: (change: FileChange) => void, onError: () => void): () => void {
  const name = basename(filePath);
  const read = () => {
    try {
      return statSync(filePath);
    } catch {
      return undefined;
    }
  };
  const first = read();
  let last = first ? { mtimeMs: first.mtimeMs, ctimeMs: first.ctimeMs, ino: first.ino, size: first.size } : undefined;
  let watcher: FSWatcher | undefined = watch(dirname(filePath), (_event, changed) => {
    if (changed != null && changed.toString() !== name) return;
    const s = read();
    if (!s) {
      if (!last) return;
      last = undefined;
      onChange({ mtime: new Date().toISOString(), size: 0 });
      return;
    }
    if (last && s.mtimeMs === last.mtimeMs && s.ctimeMs === last.ctimeMs && s.ino === last.ino && s.size === last.size) return;
    last = { mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, ino: s.ino, size: s.size };
    onChange({ mtime: s.mtime.toISOString(), size: s.size });
  });
  const stop = () => {
    try {
      watcher?.close();
    } catch {
      // Already closed.
    }
    watcher = undefined;
  };
  watcher.on("error", () => {
    stop();
    onError();
  });
  return stop;
}
