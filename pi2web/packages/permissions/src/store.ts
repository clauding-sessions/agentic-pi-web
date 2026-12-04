// The rules in `tool-permissions.json` in Pi2Web's state directory (never in
// pi's files: pi does not know them). Read for every tool call, so the parsed
// file is kept until its size or time changes. A missing file means the
// defaults; a file that cannot be read means every call is asked about until
// the rules are saved again, never that they are off.
import { constants } from "node:fs";
import { mkdir, open, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_SETTINGS, SettingsSchema, type PermissionSettings } from "./rules.ts";

const FILE = "tool-permissions.json";
const MAX_BYTES = 1024 * 1024;

/** What a file that cannot be read stands for: every call asked about. */
export const UNREADABLE_SETTINGS: PermissionSettings = { version: 1, enabled: true, defaultAction: "ask", rules: [] };

export interface StoredSettings {
  settings: PermissionSettings;
  /** Set when the file exists but cannot be used. */
  unreadable?: true;
}

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

export class PermissionStore {
  readonly path: string;
  private cached: { key: string; value: StoredSettings } | undefined;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(stateDir: string) {
    this.path = join(stateDir, FILE);
  }

  async read(): Promise<StoredSettings> {
    let key: string;
    try {
      const info = await stat(this.path);
      key = `${info.size}:${info.mtimeMs}:${info.ino}`;
    } catch (error) {
      if (code(error) === "ENOENT") return { settings: DEFAULT_SETTINGS };
      return { settings: UNREADABLE_SETTINGS, unreadable: true };
    }
    if (this.cached?.key === key) return this.cached.value;
    const value = await this.load();
    this.cached = { key, value };
    return value;
  }

  private async load(): Promise<StoredSettings> {
    try {
      const handle = await open(this.path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > MAX_BYTES) throw new Error("not usable");
        const parsed = SettingsSchema.safeParse(JSON.parse(await handle.readFile("utf8")));
        if (!parsed.success) throw new Error("not usable");
        return { settings: parsed.data };
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (code(error) === "ENOENT") return { settings: DEFAULT_SETTINGS };
      return { settings: UNREADABLE_SETTINGS, unreadable: true };
    }
  }

  /** Replaces the file atomically (0600); writes run one after another. */
  write(settings: PermissionSettings): Promise<void> {
    const run = this.writing.then(async () => {
      await mkdir(join(this.path, ".."), { recursive: true, mode: 0o700 });
      const temp = `${this.path}.${process.pid}.${Date.now()}.tmp`;
      try {
        await writeFile(temp, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600, flag: "wx" });
        await rename(temp, this.path);
      } catch (error) {
        await unlink(temp).catch(() => undefined);
        throw error;
      }
      this.cached = undefined;
    });
    this.writing = run.catch(() => undefined);
    return run;
  }
}
