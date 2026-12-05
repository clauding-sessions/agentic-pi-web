// Watches the workflow folders for files changed outside Pi2Web (01 §1) and reports them
// once the changes settle.
import { existsSync, type FSWatcher, watch } from "node:fs";

const WATCH_DEBOUNCE_MS = 500;

export class FolderWatcher {
  private readonly watchers = new Map<string, FSWatcher>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly onChange: () => void;

  constructor(onChange: () => void) {
    this.onChange = onChange;
  }

  /** Watches exactly `folders`: new ones are added, ones no longer listed closed. */
  watch(folders: Iterable<string>): void {
    const dirs = new Set(folders);
    for (const [dir, watcher] of this.watchers) {
      if (dirs.has(dir)) continue;
      watcher.close();
      this.watchers.delete(dir);
    }
    for (const dir of dirs) {
      if (this.watchers.has(dir) || !existsSync(dir)) continue;
      try {
        const watcher = watch(dir, { persistent: false }, () => {
          if (this.timer) clearTimeout(this.timer);
          this.timer = setTimeout(this.onChange, WATCH_DEBOUNCE_MS);
          this.timer.unref?.();
        });
        watcher.on("error", () => {
          watcher.close();
          this.watchers.delete(dir);
        });
        this.watchers.set(dir, watcher);
      } catch {
        // A folder that cannot be watched is still read at every list request.
      }
    }
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
  }
}
