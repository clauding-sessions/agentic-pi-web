// The folders granted to the sandbox, in `sandbox-folders.json` in Pi2Web's
// state directory (pi does not know them). Read at every sandbox setup, so the
// parsed file is kept until its size or time changes. A missing file grants
// nothing; a file that cannot be read grants nothing either (fail closed:
// fewer folders, never more) and is reported until saved again.
import { constants } from "node:fs";
import { mkdir, open, rename, stat, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import { MAX_SANDBOX_FOLDERS } from "@pi2web/bridge";
import { z } from "zod";

const FILE = "sandbox-folders.json";
const MAX_BYTES = 1024 * 1024;

// eslint-disable-next-line no-control-regex -- a path with one cannot be bound or shown safely
const CONTROL = /[\u0000-\u001f\u007f]/;

/** An absolute path in its plain form: no `..`, no `//`, no trailing slash, no control characters. */
const PlainPath = z
  .string()
  .min(1)
  .max(4096)
  .refine((path) => isAbsolute(path) && !CONTROL.test(path) && resolve(path) === path, "must be a plain absolute path");

export const FolderSchema = z.object({
  path: PlainPath.refine((path) => path !== sep, "the whole system cannot be granted"),
  access: z.enum(["read", "write"]),
  /** Only for sessions in this project folder (or below it); every project when left out. */
  project: PlainPath.optional(),
});

export const SandboxFoldersSchema = z.object({
  version: z.literal(1),
  folders: z.array(FolderSchema).max(MAX_SANDBOX_FOLDERS),
});

export type SandboxFolders = z.infer<typeof SandboxFoldersSchema>;
export type GrantedFolder = z.infer<typeof FolderSchema>;

export const NO_FOLDERS: SandboxFolders = { version: 1, folders: [] };

export interface StoredFolders {
  settings: SandboxFolders;
  /** Set when the file exists but cannot be used: nothing is granted then. */
  unreadable?: true;
}

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** True when `path` is `dir` or inside it. */
export const within = (path: string, dir: string): boolean => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/** The folders that apply to a session in `cwd`. */
export function foldersFor(settings: SandboxFolders, cwd: string): { path: string; access: "read" | "write" }[] {
  return settings.folders.filter((folder) => folder.project === undefined || within(resolve(cwd), folder.project)).map(({ path, access }) => ({ path, access }));
}

export class SandboxFolderStore {
  readonly path: string;
  private cached: { key: string; value: StoredFolders } | undefined;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(stateDir: string) {
    this.path = join(stateDir, FILE);
  }

  async read(): Promise<StoredFolders> {
    let key: string;
    try {
      const info = await stat(this.path);
      key = `${info.size}:${info.mtimeMs}:${info.ino}`;
    } catch (error) {
      if (code(error) === "ENOENT") return { settings: NO_FOLDERS };
      return { settings: NO_FOLDERS, unreadable: true };
    }
    if (this.cached?.key === key) return this.cached.value;
    const value = await this.load();
    this.cached = { key, value };
    return value;
  }

  private async load(): Promise<StoredFolders> {
    try {
      const handle = await open(this.path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > MAX_BYTES) throw new Error("not usable");
        const parsed = SandboxFoldersSchema.safeParse(JSON.parse(await handle.readFile("utf8")));
        if (!parsed.success) throw new Error("not usable");
        return { settings: parsed.data };
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (code(error) === "ENOENT") return { settings: NO_FOLDERS };
      return { settings: NO_FOLDERS, unreadable: true };
    }
  }

  /** Replaces the file atomically (0600); writes run one after another. */
  write(settings: SandboxFolders): Promise<void> {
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
