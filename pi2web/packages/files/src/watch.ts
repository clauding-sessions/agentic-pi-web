// Watching one file for the viewer's live refresh. The folder is watched, not
// the file, so a file that is replaced (an editor's atomic save) or created
// later is still seen. Events that change nothing visible (a read, an
// attribute access on some platforms) are dropped, or the viewer's refresh
// would read in a loop.
import { statSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";

export interface FileChange {
  mtime: string;
  size: number;
}

export interface FileWatch {
  close(): void;
}

/**
 * Calls `onChange` for each visible change of `filePath`, `onError` once when
 * the watch fails (its folder went away). Throws when the watch cannot start.
 */
export function watchFile(
  filePath: string,
  onChange: (change: FileChange) => void,
  onError: () => void,
  watchFn: typeof watch = watch,
): FileWatch {
  const name = basename(filePath);
  let last = statOrUndefined(filePath);
  let closed = false;
  let watcher: FSWatcher | undefined = watchFn(dirname(filePath), (_event, changed) => {
    if (closed || (changed != null && changed.toString() !== name)) return;
    const now = statOrUndefined(filePath);
    if (!now) {
      if (!last) return;
      last = undefined;
      onChange({ mtime: new Date().toISOString(), size: 0 });
      return;
    }
    if (last && now.mtimeMs === last.mtimeMs && now.ctimeMs === last.ctimeMs && now.ino === last.ino && now.size === last.size) return;
    last = now;
    onChange({ mtime: new Date(now.mtimeMs).toISOString(), size: now.size });
  });
  const close = () => {
    if (closed) return;
    closed = true;
    try {
      watcher?.close();
    } catch {
      // Already gone.
    }
    watcher = undefined;
  };
  watcher.on("error", () => {
    if (closed) return;
    close();
    onError();
  });
  return { close };
}

function statOrUndefined(path: string): { mtimeMs: number; ctimeMs: number; ino: number; size: number } | undefined {
  try {
    const { mtimeMs, ctimeMs, ino, size } = statSync(path);
    return { mtimeMs, ctimeMs, ino, size };
  } catch {
    return undefined;
  }
}
