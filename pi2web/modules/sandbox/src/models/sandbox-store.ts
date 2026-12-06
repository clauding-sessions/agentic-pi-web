// The sandbox's settings, in `sandbox.json` in Pi2Web's state directory (pi
// does not know them): the folders granted besides the project (paths or
// patterns), the sensitive places freed in them, and each project's choice for
// new sessions. Read at every sandbox setup, so the
// parsed file is kept until its size or time changes. A missing file grants
// nothing; a file that cannot be read grants nothing either (fail closed:
// fewer folders, never more) and is reported until saved again.
import { constants } from "node:fs";
import { mkdir, open, rename, stat, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import { MAX_SANDBOX_FOLDERS } from "@pi2web/bridge";
import { globProblem } from "@pi2web/shared/path-glob";
import { z } from "zod";

const FILE = "sandbox.json";
export const MAX_SANDBOX_PROJECTS = 200;
export const MAX_WRITABLE_SENSITIVE = 100;
const MAX_BYTES = 1024 * 1024;

// eslint-disable-next-line no-control-regex -- a path with one cannot be bound or shown safely
const CONTROL = /[\u0000-\u001f\u007f]/;

/** An absolute path in its plain form: no `..`, no `//`, no trailing slash, no control characters. */
const PlainPath = z
  .string()
  .min(1)
  .max(4096)
  .refine((path) => isAbsolute(path) && !CONTROL.test(path) && resolve(path) === path, "must be a plain absolute path");

/** A plain path, or a pattern with `*` and `?` within its parts (@pi2web/shared/path-glob). */
const PathOrPattern = PlainPath.superRefine((path, ctx) => {
  const problem = globProblem(path);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});

export const FolderSchema = z.object({
  path: PathOrPattern.refine((path) => path !== sep, "the whole system cannot be granted"),
  access: z.enum(["read", "write"]),
  /** Only for sessions in this project folder (or below it); every project when left out. */
  project: PlainPath.optional(),
});

/** A project's choice for its new sessions (the composer starts from it; each session keeps its own). */
export const ProjectSchema = z.object({
  path: PlainPath,
  enabled: z.boolean(),
  network: z.boolean(),
});

export const SandboxSettingsSchema = z
  .object({
    version: z.literal(1),
    folders: z.array(FolderSchema).max(MAX_SANDBOX_FOLDERS),
    projects: z.array(ProjectSchema).max(MAX_SANDBOX_PROJECTS),
    /** Tools outside the sandbox (other extensions', MCP) in a sandboxed session: asked about (the default) or run unasked (T8.1/1). */
    outsideTools: z.enum(["ask", "allow"]).optional(),
    /** Sensitive places freed (T8.1/8): writable in a folder granted for writing, or a socket folder reachable in a grant. */
    writableSensitive: z.array(PathOrPattern).max(MAX_WRITABLE_SENSITIVE).optional(),
  })
  .refine((settings) => new Set(settings.projects.map((project) => project.path)).size === settings.projects.length, "a project is listed twice");

export type SandboxSettings = z.infer<typeof SandboxSettingsSchema>;
export type GrantedFolder = z.infer<typeof FolderSchema>;

export const NO_SETTINGS: SandboxSettings = { version: 1, folders: [], projects: [] };

export interface StoredSettings {
  settings: SandboxSettings;
  /** Set when the file exists but cannot be used: nothing is granted then. */
  unreadable?: true;
}

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** True when `path` is `dir` or inside it. */
export const within = (path: string, dir: string): boolean => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/** The folders that apply to a session in `cwd`. */
export function foldersFor(settings: SandboxSettings, cwd: string): { path: string; access: "read" | "write" }[] {
  return settings.folders.filter((folder) => folder.project === undefined || within(resolve(cwd), folder.project)).map(({ path, access }) => ({ path, access }));
}

export class SandboxStore {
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
      if (code(error) === "ENOENT") return { settings: NO_SETTINGS };
      return { settings: NO_SETTINGS, unreadable: true };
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
        const parsed = SandboxSettingsSchema.safeParse(JSON.parse(await handle.readFile("utf8")));
        if (!parsed.success) throw new Error("not usable");
        return { settings: parsed.data };
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (code(error) === "ENOENT") return { settings: NO_SETTINGS };
      return { settings: NO_SETTINGS, unreadable: true };
    }
  }

  /** Replaces the file atomically (0600); writes run one after another. */
  write(settings: SandboxSettings): Promise<void> {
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
