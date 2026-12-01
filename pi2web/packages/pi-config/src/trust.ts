// Project trust as pi keeps it (pi's docs/security.md, "Understand project
// trust"): decisions in `<agent dir>/trust.json`, keyed by canonical folder
// path, the nearest decision of a folder or an ancestor applying. pi has no
// command that saves one outside its TUI (`/trust`), so Pi2Web reads and
// writes the file the way pi 1.7 does (`core/trust-manager.js`): under pi's
// own lock (the folder `trust.json.lock`, stale after 10 s), the same format
// (sorted keys, `true`/`false`), so pi and Pi2Web never overwrite each other.
import { constants, existsSync, realpathSync } from "node:fs";
import { mkdir, open, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

/** What under `<folder>/.pi` makes pi ask for trust. */
const TRUST_REQUIRING_RESOURCES = ["settings.json", "mcp.json", "extensions", "skills", "prompts", "themes", "SYSTEM.md", "APPEND_SYSTEM.md"];
const LOCK_STALE_MS = 10_000;
const LOCK_ATTEMPTS = 10;
const LOCK_DELAY_MS = 20;
const TRUST_FILE_MAX_BYTES = 4 * 1024 * 1024;

export interface ProjectTrustStatus {
  requiresTrust: boolean;
  trusted: boolean;
  /** The nearest decision for the folder or an ancestor; null when there is none. */
  decision: boolean | null;
  /** The folder that decision is recorded for (its canonical path). */
  decisionPath?: string;
  /** The decision is an ancestor's. */
  inherited: boolean;
  /** `trust.json` could not be read; only for a folder that needs no trust (it then counts as trusted). */
  decisionError?: string;
}

export class TrustStoreError extends Error {}

const canonical = (path: string) => {
  try {
    return realpathSync(resolve(path));
  } catch {
    return resolve(path);
  }
};

/** pi's rule: a trust-requiring entry in `<cwd>/.pi`, or a project `.agents/skills` in the folder or above (not the user's own). */
export function requiresProjectTrust(cwd: string, home: string): boolean {
  let dir = canonical(cwd);
  if (TRUST_REQUIRING_RESOURCES.some((entry) => existsSync(join(dir, ".pi", entry)))) return true;
  const userSkills = join(canonical(home), ".agents", "skills");
  for (;;) {
    const skills = join(dir, ".agents", "skills");
    if (skills !== userSkills && existsSync(skills)) return true;
    if (dirname(dir) === dir) return false;
    dir = dirname(dir);
  }
}

async function readTrustFile(path: string): Promise<Record<string, boolean | null>> {
  let handle;
  try {
    // A FIFO or device there must not hang the server: open without blocking, read only a regular file.
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new TrustStoreError("Cannot read pi's trust.json");
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > TRUST_FILE_MAX_BYTES) throw new TrustStoreError("pi's trust.json is not a readable file");
    let parsed: unknown;
    try {
      parsed = JSON.parse((await handle.readFile("utf8")).replace(/^\uFEFF/, ""));
    } catch {
      throw new TrustStoreError("pi's trust.json is not valid JSON");
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new TrustStoreError("pi's trust.json is not an object");
    const data: Record<string, boolean | null> = Object.create(null) as Record<string, boolean | null>;
    for (const [key, value] of Object.entries(parsed)) {
      if (value !== true && value !== false && value !== null) throw new TrustStoreError("pi's trust.json holds a value other than true, false or null");
      data[key] = value;
    }
    return data;
  } finally {
    await handle.close();
  }
}

/** pi's lock: a folder made atomically; one older than 10 s is stale and taken over. */
async function withLock<T>(trustPath: string, fn: () => Promise<T>): Promise<T> {
  const lock = `${trustPath}.lock`;
  await mkdir(dirname(trustPath), { recursive: true });
  for (let attempt = 1; ; attempt++) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw new TrustStoreError("Cannot lock pi's trust.json");
      const age = await stat(lock).then((s) => Date.now() - s.mtimeMs, () => 0);
      if (age > LOCK_STALE_MS) {
        await rm(lock, { recursive: true, force: true });
        continue;
      }
      if (attempt >= LOCK_ATTEMPTS) throw new TrustStoreError("pi's trust.json is locked by another process");
      await new Promise((r) => setTimeout(r, LOCK_DELAY_MS));
    }
  }
  try {
    return await fn();
  } finally {
    await rmdir(lock).catch(() => undefined);
  }
}

function nearest(data: Record<string, boolean | null>, cwd: string): { path: string; decision: boolean } | null {
  for (let dir = canonical(cwd); ; dir = dirname(dir)) {
    const value = Object.hasOwn(data, dir) ? data[dir] : undefined;
    if (value === true || value === false) return { path: dir, decision: value };
    if (dirname(dir) === dir) return null;
  }
}

export class ProjectTrust {
  readonly trustPath: string;
  private readonly home: string;

  constructor(agentDir: string, home: string) {
    this.trustPath = join(agentDir, "trust.json");
    this.home = home;
  }

  /** Whether the folder needs trust, and the decision that answers it. Throws TrustStoreError when it needs trust and the file cannot be read. */
  async status(cwd: string): Promise<ProjectTrustStatus> {
    const requiresTrust = requiresProjectTrust(cwd, this.home);
    let entry: { path: string; decision: boolean } | null;
    try {
      entry = await withLock(this.trustPath, async () => nearest(await readTrustFile(this.trustPath), cwd));
    } catch (error) {
      // A folder that needs no trust never failed on the store: it reads trusted.
      if (!requiresTrust && error instanceof TrustStoreError) return { requiresTrust, trusted: true, decision: null, inherited: false, decisionError: error.message };
      throw error;
    }
    const described = entry ? { decision: entry.decision, decisionPath: entry.path, inherited: entry.path !== canonical(cwd) } : { decision: null, inherited: false };
    // As pi 1.7 resolves it: a folder that needs no trust is trusted unless a saved decision says otherwise.
    return { requiresTrust, trusted: requiresTrust ? entry?.decision === true : (entry?.decision ?? true), ...described };
  }

  /** Records `decision` for the folder's canonical path, as `/trust` does. */
  async set(cwd: string, decision: boolean): Promise<void> {
    await withLock(this.trustPath, async () => {
      const data = await readTrustFile(this.trustPath);
      data[canonical(cwd)] = decision;
      // pi's own format: sorted keys, its `null` entries kept.
      const sorted: Record<string, boolean | null> = {};
      for (const key of Object.keys(data).sort()) sorted[key] = data[key] ?? null;
      // Replaced whole: a reader never sees half a file.
      const temp = `${this.trustPath}.${process.pid}.tmp`;
      await writeFile(temp, `${JSON.stringify(sorted, null, 2)}\n`, { mode: 0o600 });
      await rename(temp, this.trustPath);
    });
  }
}
