// Watching one file for the viewer's live refresh. The folder is watched, not
// the file, so a file replaced by rename (an editor's save, pi's write) and a
// file deleted or created again are seen too.
import { statSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";

export interface FileChange {
  mtime: string;
  size: number;
}

/** Calls `onChange` when the file's size, times or inode change; `onError` once when the watcher fails. Returns the stop function. */
export function watchFile(filePath: string, onChange: (change: FileChange) => void, onError: () => void): () => void {
  let last = snapshot(filePath);
  const name = basename(filePath);
  let watcher: FSWatcher | null = watch(dirname(filePath), (_event, changed) => {
    if (changed != null && changed.toString() !== name) return;
    const now = snapshot(filePath);
    // Some platforms report reads and attribute access; an unchanged file must not reload the viewer.
    if (now && last && now.mtimeMs === last.mtimeMs && now.ctimeMs === last.ctimeMs && now.ino === last.ino && now.size === last.size) return;
    if (!now && !last) return;
    last = now;
    onChange(now ? { mtime: new Date(now.mtimeMs).toISOString(), size: now.size } : { mtime: new Date().toISOString(), size: 0 });
  });
  const stop = () => {
    try {
      watcher?.close();
    } catch {
      // Already closed.
    }
    watcher = null;
  };
  watcher.on("error", () => {
    if (!watcher) return;
    stop();
    onError();
  });
  return stop;
}

function snapshot(filePath: string) {
  try {
    const s = statSync(filePath);
    return { mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, ino: s.ino, size: s.size };
  } catch {
    return undefined;
  }
}
