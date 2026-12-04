// pi's project trust (docs/security.md, "Understand project trust"): the
// decisions in `<agent dir>/trust.json`, keyed by a folder's real path, the
// nearest one for a folder or an ancestor applying. Pi2Web reads and writes
// that file itself, as pi does (decided with the user, 2026-12-01; PLAN §8
// E20): the same format, the same lock (`trust.json.lock`, a folder made with
// mkdir, stale after 10 s, as pi's proper-lockfile takes it), so the pi CLI
// and Pi2Web share every decision. Pi2Web writes only `true` for one folder.
import { constants, existsSync, realpathSync } from "node:fs";
import { open, writeFile } from "node:fs/promises";
import { PiLockError, withPiLock } from "./lock.ts";
import { readJsonObjectSync } from "./settings.ts";
import { dirname, join, resolve } from "node:path";

/** What pi gates behind trust under `<cwd>/.pi` (pi 1.7 trust-manager). */
const TRUST_REQUIRING_PROJECT_CONFIG_RESOURCES = ["settings.json", "mcp.json", "extensions", "skills", "prompts", "themes", "SYSTEM.md", "APPEND_SYSTEM.md"];
const MAX_TRUST_FILE_BYTES = 4 * 1024 * 1024;

export class TrustUnreadableError extends Error {}

export interface TrustStatus {
  requiresTrust: boolean;
  trusted: boolean;
  decision: boolean | null;
  decisionPath?: string;
  inherited: boolean;
  decisionError?: string;
}

/** pi's `canonicalizePath(resolvePath(p))`: the real path, else the resolved one. */
export function canonical(path: string): string {
  const resolved = resolve(path);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/** Whether the folder holds resources that need a trust decision: `.pi/<resource>`, or `.agents/skills` here or above (not the user's own). */
export function requiresTrust(cwd: string, home: string): boolean {
  let current = canonical(cwd);
  if (TRUST_REQUIRING_PROJECT_CONFIG_RESOURCES.some((entry) => existsSync(join(current, ".pi", entry)))) return true;
  const userSkills = join(canonical(home), ".agents", "skills");
  for (;;) {
    const skills = join(current, ".agents", "skills");
    if (skills !== userSkills && existsSync(skills)) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

type TrustData = Record<string, boolean | null>;

export class TrustStore {
  private readonly path: string;
  private readonly lockPath: string;

  constructor(agentDir: string) {
    this.path = join(resolve(agentDir), "trust.json");
    this.lockPath = `${this.path}.lock`;
  }

  private async withLock<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await withPiLock(this.path, work, this.lockPath);
    } catch (error) {
      if (error instanceof PiLockError) throw new TrustUnreadableError(error.message.replace(this.path, "trust.json"));
      throw error;
    }
  }

  private async read(): Promise<TrustData> {
    let handle;
    try {
      handle = await open(this.path, constants.O_RDONLY | constants.O_NONBLOCK);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw new TrustUnreadableError("trust.json cannot be read");
    }
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_TRUST_FILE_BYTES) throw new TrustUnreadableError("trust.json is not a readable file");
      let parsed: unknown;
      try {
        parsed = JSON.parse((await handle.readFile("utf8")).replace(/^\uFEFF/, ""));
      } catch {
        throw new TrustUnreadableError("trust.json is not valid JSON");
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new TrustUnreadableError("trust.json is not an object");
      const data: TrustData = Object.create(null) as TrustData;
      for (const [key, value] of Object.entries(parsed)) {
        if (value !== true && value !== false && value !== null) throw new TrustUnreadableError("trust.json holds a value that is not a decision");
        data[key] = value;
      }
      return data;
    } finally {
      await handle.close();
    }
  }

  /** The nearest decision for `cwd` or an ancestor. */
  async entry(cwd: string): Promise<{ path: string; decision: boolean } | null> {
    return this.withLock(async () => {
      const data = await this.read();
      let current = canonical(cwd);
      for (;;) {
        const value = data[current];
        if (value === true || value === false) return { path: current, decision: value };
        const parent = dirname(current);
        if (parent === current) return null;
        current = parent;
      }
    });
  }

  /** Saves `true` for exactly this folder, as pi's `/trust` "Trust" does. */
  async trust(cwd: string): Promise<string> {
    const key = canonical(cwd);
    await this.withLock(async () => {
      const data = await this.read();
      data[key] = true;
      const sorted: TrustData = Object.create(null) as TrustData;
      for (const name of Object.keys(data).sort()) sorted[name] = data[name] ?? null;
      // Written in place as pi writes it (a linked trust.json stays a link), under the lock pi reads with.
      await writeFile(this.path, `${JSON.stringify(sorted, null, 2)}\n`, "utf8");
    });
    return key;
  }

  /** Takes back a `true` this server wrote for exactly this folder (a step that failed after trusting); anything else stays. */
  async untrust(cwd: string): Promise<void> {
    const key = canonical(cwd);
    await this.withLock(async () => {
      const data = await this.read();
      if (data[key] !== true) return;
      Reflect.deleteProperty(data, key);
      await writeFile(this.path, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    });
  }

  /**
   * The nearest decision for `cwd` or an ancestor, read synchronously and
   * without the lock, for the workflow engine's synchronous checks. A file
   * that cannot be read (or is being written) counts as no decision: fail closed.
   */
  decisionSync(cwd: string): boolean | null {
    const data = readJsonObjectSync(this.path, MAX_TRUST_FILE_BYTES);
    if (!data) return null;
    let current = canonical(cwd);
    for (;;) {
      const value = Object.hasOwn(data, current) ? data[current] : undefined;
      if (value === true || value === false) return value;
      const parent = dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }

  /** The folder's trust as the dialog shows it (Pi Web's `getProjectTrustStatus`). */
  async status(cwd: string, home: string): Promise<TrustStatus> {
    const required = requiresTrust(cwd, home);
    const describe = (entry: { path: string; decision: boolean } | null) =>
      entry ? { decision: entry.decision, decisionPath: entry.path, inherited: entry.path !== canonical(cwd) } : { decision: null, inherited: false };
    if (!required) {
      try {
        const entry = await this.entry(cwd);
        return { requiresTrust: false, trusted: entry?.decision ?? true, ...describe(entry) };
      } catch (error) {
        // A folder that needs no trust is trusted whatever the file says; say why the decision is unknown.
        return { requiresTrust: false, trusted: true, decision: null, inherited: false, decisionError: error instanceof Error ? error.message : "trust.json cannot be read" };
      }
    }
    const entry = await this.entry(cwd);
    return { requiresTrust: true, trusted: entry?.decision === true, ...describe(entry) };
  }
}
