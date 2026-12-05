// Adding a project server to a fresh folder trusts the folder in the same
// step (Pi Web's lib/project-trust.ts, fresh-folder part): only a folder with
// nothing that needs trust and no decision here or above, and never one whose
// decision would reach further than itself, since every folder below inherits
// it: the home folder, a filesystem root, one that holds the home folder,
// pi's agent folder, another folder Pi2Web knows (the file scope's roots), or
// a project below it that needs trust and has no decision of its own.
import { lstat, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isWithin } from "@pi2web/files";
import { canonical, requiresTrust, TrustStore, TrustUnreadableError, type TrustStatus } from "@pi2web/pi-config";
import type { FreshFolderTrustBreadth } from "@pi2web/shared/mcp-api-types";

const TRUST_ENTRIES = ["settings.json", "mcp.json", "extensions", "skills", "prompts", "themes", "SYSTEM.md", "APPEND_SYSTEM.md"];
export const NESTED_PROJECT_SCAN_DEPTH = 4;
export const NESTED_PROJECT_SCAN_MAX_FOLDERS = 2000;
const SKIP = new Set(["node_modules", ".git", ".pi", ".agents"]);

/** Something is there by `lstat`: a dangling link or a FIFO counts. */
const somethingAt = (path: string) => lstat(path).then(() => true, () => false);

async function hasOwnTrustEntries(folder: string): Promise<boolean> {
  const configDir = join(folder, ".pi");
  if (await lstat(configDir).then((s) => s.isSymbolicLink(), () => false) && canonical(configDir) === configDir) return true;
  for (const entry of TRUST_ENTRIES) if (await somethingAt(join(configDir, entry))) return true;
  return false;
}

/** Anything where pi looks for trust-requiring resources, by `lstat` (stricter than pi's check: a link to nothing counts). */
export async function hasTrustRelevantEntries(cwd: string, home: string): Promise<boolean> {
  const folder = canonical(cwd);
  if (await hasOwnTrustEntries(folder)) return true;
  const userSkills = join(canonical(home), ".agents", "skills");
  for (let current = folder; ; current = dirname(current)) {
    const skills = join(current, ".agents", "skills");
    if (skills !== userSkills && (await somethingAt(skills))) return true;
    if (dirname(current) === current) return false;
  }
}

/** A folder below `cwd` that would inherit its decision: resources that need trust and no decision of its own (breadth first, 4 levels, 2000 folders). */
export async function findInheritingTrustProject(cwd: string, store: TrustStore): Promise<FreshFolderTrustBreadth | undefined> {
  const folder = canonical(cwd);
  const hasDecision = (path: string) => store.entry(path).then((e) => e !== null, () => false);
  let read = 0;
  let level = [folder];
  for (let depth = 0; depth <= NESTED_PROJECT_SCAN_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      if (read >= NESTED_PROJECT_SCAN_MAX_FOLDERS) return { kind: "too-many-folders", path: folder };
      read++;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => undefined);
      if (!entries) continue;
      const names = new Set(entries.map((e) => e.name));
      if (depth > 0) {
        const needsTrust = (names.has(".pi") && (await hasOwnTrustEntries(dir))) || (names.has(".agents") && (await somethingAt(join(dir, ".agents", "skills"))));
        if (needsTrust && !(await hasDecision(dir))) return { kind: "contains-project", path: dir };
      }
      if (depth < NESTED_PROJECT_SCAN_DEPTH) next.push(...entries.filter((e) => e.isDirectory() && !SKIP.has(e.name)).map((e) => join(dir, e.name)));
    }
    level = next;
  }
  return undefined;
}

/** Why trusting `cwd` would trust more than the one folder; undefined when it would not. */
export async function freshFolderTrustBreadth(cwd: string, options: { agentDir: string; home: string; knownFolders: Iterable<string>; store: TrustStore }): Promise<FreshFolderTrustBreadth | undefined> {
  const folder = canonical(cwd);
  if (dirname(folder) === folder) return { kind: "root", path: folder };
  const home = canonical(options.home);
  if (folder === home) return { kind: "home", path: folder };
  if (isWithin(home, folder)) return { kind: "contains-home", path: home };
  const agentDir = canonical(options.agentDir);
  if (isWithin(agentDir, folder)) return { kind: "contains-agent-dir", path: agentDir };
  for (const known of options.knownFolders) {
    const knownFolder = canonical(known);
    if (knownFolder !== folder && isWithin(knownFolder, folder)) return { kind: "contains-folder", path: knownFolder };
  }
  return findInheritingTrustProject(folder, options.store);
}

export type FreshFolderTrustResult<T> =
  | { ok: true; value: T; status: TrustStatus }
  | { ok: false; reason: "trust-too-broad"; breadth: FreshFolderTrustBreadth; error: string }
  | { ok: false; reason: "folder-not-fresh"; status?: TrustStatus; error: string }
  | { ok: false; reason: "trust-unreadable"; error: string }
  | { ok: false; reason: "write-failed"; writeError: unknown; rollbackError?: string; status?: TrustStatus };

const chains = new Map<string, Promise<unknown>>();

/**
 * Trusts a fresh folder, then runs `write`, one request per folder at a time,
 * with the folder checked again inside: a folder that changed since the panel
 * offered the step (resources arrived, a decision was given) is refused, as
 * trusting it would also trust what arrived, unseen. A failed write takes the
 * decision back.
 */
export async function trustFreshFolderAndWrite<T>(cwd: string, write: () => Promise<T>, options: { agentDir: string; home: string; knownFolders: Iterable<string> }): Promise<FreshFolderTrustResult<T>> {
  const store = new TrustStore(options.agentDir);
  const breadth = await freshFolderTrustBreadth(cwd, { ...options, store });
  if (breadth) return { ok: false, reason: "trust-too-broad", breadth, error: `Trusting ${cwd} would also trust ${breadth.path}` };
  const key = canonical(cwd);
  const run = async (): Promise<FreshFolderTrustResult<T>> => {
    const status = () => store.status(cwd, options.home).catch(() => undefined);
    const notFresh = async (error: string): Promise<FreshFolderTrustResult<T>> => {
      const now = await status();
      return { ok: false, reason: "folder-not-fresh", ...(now ? { status: now } : {}), error };
    };
    if (requiresTrust(cwd, options.home) || (await hasTrustRelevantEntries(cwd, options.home))) return notFresh(`${cwd} now has project resources that need trust`);
    let entry;
    try {
      entry = await store.entry(cwd);
    } catch (error) {
      return { ok: false, reason: "trust-unreadable", error: error instanceof TrustUnreadableError ? error.message : "trust.json cannot be read" };
    }
    if (entry) return notFresh(`${entry.path} has a trust decision now`);
    const nested = await findInheritingTrustProject(cwd, store);
    if (nested) return { ok: false, reason: "trust-too-broad", breadth: nested, error: `Trusting ${cwd} would also trust ${nested.path}` };
    try {
      await store.trust(cwd);
    } catch (error) {
      return { ok: false, reason: "trust-unreadable", error: error instanceof Error ? error.message : "trust.json cannot be written" };
    }
    try {
      const value = await write();
      const now = await status();
      return now ? { ok: true, value, status: now } : { ok: true, value, status: { requiresTrust: true, trusted: true, decision: true, decisionPath: key, inherited: false } };
    } catch (writeError) {
      let rollbackError: string | undefined;
      await store.untrust(cwd).catch((error: unknown) => {
        rollbackError = error instanceof Error ? error.message : "trust.json cannot be written";
      });
      const now = await status();
      return { ok: false, reason: "write-failed", writeError, ...(rollbackError ? { rollbackError } : {}), ...(now ? { status: now } : {}) };
    }
  };
  const previous = chains.get(key) ?? Promise.resolve();
  const result = previous.then(run, run);
  const tail = result.catch(() => undefined);
  chains.set(key, tail);
  void tail.then(() => {
    if (chains.get(key) === tail) chains.delete(key);
  });
  return result;
}
