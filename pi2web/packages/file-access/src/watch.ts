// Live sync for an open file: a watch on its folder (so a file written by
// rename, as editors and pi's tools do, keeps being followed) that reports
// the file's version when it really changed.
import { watch, type Stats } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, dirname } from "node:path";

export interface FileChange {
  mtime: string;
  size: number;
}

/**
 * Watches `filePath` (which may not exist yet). `onChange` gets the new
 * version; `onEnd` runs once if the watch fails. Returns the stop function.
 */
export function watchFile(filePath: string, initial: Stats | undefined, onChange: (change: FileChange) => void, onEnd: () => void): () => void {
  let last = initial ? { mtimeMs: initial.mtimeMs, ctimeMs: initial.ctimeMs, ino: initial.ino, size: initial.size } : undefined;
  const name = basename(filePath);
  let stopped = false;
  // Changes are checked one after another, so two events never report the same version twice.
  let chain = Promise.resolve();
  const check = () => {
    chain = chain.then(async () => {
      const s = await stat(filePath).catch(() => undefined);
      if (stopped) return;
      if (!s) {
        if (!last) return;
        last = undefined;
        onChange({ mtime: new Date().toISOString(), size: 0 });
        return;
      }
      // Some platforms report reads and attribute access; only a new version counts.
      if (last && s.mtimeMs === last.mtimeMs && s.ctimeMs === last.ctimeMs && s.ino === last.ino && s.size === last.size) return;
      last = { mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, ino: s.ino, size: s.size };
      onChange({ mtime: s.mtime.toISOString(), size: s.size });
    });
  };
  const watcher = watch(dirname(filePath), (_event, changed) => {
    if (changed == null || changed.toString() === name) check();
  });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    watcher.close();
  };
  watcher.on("error", () => {
    stop();
    onEnd();
  });
  return stop;
}
