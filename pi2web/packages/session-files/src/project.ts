// Which project a session's folder belongs to, for grouping the list: the
// checkout's top folder, its branch, and whether it is a linked worktree (then
// it groups under the main repository). Pi Web ran `git rev-parse` for this;
// here git's own files are read instead (`.git`, `HEAD`, `commondir`), so
// listing sessions never starts git, and no repository config (fsmonitor,
// hooks) can run anything (PLAN.md §7 E9). Reads are small and bounded.
import { existsSync } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

export interface ProjectInfo {
  projectRoot: string;
  /** The branch checked out; null outside git or on a detached HEAD. */
  branch: string | null;
  isWorktree: boolean;
  /** The folder is a checkout's top folder (only there is the worktree switcher meaningful). */
  isTopLevel: boolean;
}

const READ_MAX = 4096;
const CACHE_MS = 10_000;
const cache = new Map<string, { info: ProjectInfo; until: number }>();

async function readSmall(path: string, max = READ_MAX): Promise<string | undefined> {
  let file;
  try {
    file = await open(path, "r");
    const buffer = Buffer.alloc(max);
    const { bytesRead } = await file.read(buffer, 0, max, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return undefined;
  } finally {
    await file?.close();
  }
}

const realOrSelf = async (path: string) => realpath(path).catch(() => path);
const fallback = (cwd: string): ProjectInfo => ({ projectRoot: cwd, branch: null, isWorktree: false, isTopLevel: false });

/** A stable key for comparing project folders (POSIX: normalized, no trailing slash). */
export function projectIdentityKey(projectRoot: string): string {
  if (!projectRoot) return projectRoot;
  const normalized = resolve(projectRoot);
  return normalized.length > 1 && normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

/** After a worktree was added or removed: the next lookup reads git's files again. */
export function invalidateProjectCache(): void {
  cache.clear();
}

export async function resolveProject(cwd: string): Promise<ProjectInfo> {
  const hit = cache.get(cwd);
  if (hit && hit.until > Date.now()) return hit.info;
  const info = await resolveUncached(cwd);
  if (cache.size > 512) cache.clear();
  cache.set(cwd, { info, until: Date.now() + CACHE_MS });
  return info;
}

async function resolveUncached(cwd: string): Promise<ProjectInfo> {
  if (!isAbsolute(cwd)) return fallback(cwd);
  if (!existsSync(cwd)) return inferRemovedWorktree(cwd) ?? fallback(cwd);
  const real = await realOrSelf(cwd);
  // The nearest folder upward that holds `.git`.
  let top: string | undefined;
  for (let dir = real; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) {
      top = dir;
      break;
    }
    if (dirname(dir) === dir) break;
  }
  if (!top) return fallback(cwd);
  const dotGit = join(top, ".git");
  let gitDir = dotGit;
  try {
    if ((await stat(dotGit)).isFile()) {
      const pointer = /^gitdir:\s*(.+)\s*$/m.exec((await readSmall(dotGit)) ?? "")?.[1];
      if (!pointer) return fallback(cwd);
      gitDir = resolve(top, pointer.trim());
    }
  } catch {
    return fallback(cwd);
  }
  const common = (await readSmall(join(gitDir, "commondir")))?.trim();
  const commonDir = common ? resolve(gitDir, common) : gitDir;
  const isTopLevel = top === real;
  const isWorktree = isTopLevel && (await realOrSelf(gitDir)) !== (await realOrSelf(commonDir));
  const head = (await readSmall(join(gitDir, "HEAD")))?.trim() ?? "";
  const branch = /^ref: refs\/heads\/(.+)$/.exec(head)?.[1] ?? null;
  // A linked worktree groups under its main repository; a subfolder keeps its own identity.
  const root = isWorktree ? await rootFromCommonDir(commonDir) : top;
  return { projectRoot: isTopLevel ? await realOrSelf(root) : cwd, branch, isWorktree, isTopLevel };
}

/** `core.worktree` from a git dir's own config (the `[core]` section), read as text. */
function coreWorktree(config: string | undefined): string | undefined {
  let inCore = false;
  for (const line of (config ?? "").split("\n")) {
    const section = /^\s*\[([^\]]+)\]/.exec(line);
    if (section) inCore = section[1]?.trim().toLowerCase() === "core";
    const value = inCore ? /^\s*worktree\s*=\s*(.*?)\s*$/i.exec(line)?.[1] : undefined;
    if (value) return value.replace(/^"(.*)"$/, "$1");
  }
  return undefined;
}

/**
 * The folder a repository's worktrees group under (Pi Web's
 * `repoRootFromCommonDir`): the folder holding `.git`, or one whose `.git`
 * file points at the common dir (`project/.bare`, a submodule's checkout,
 * which its git dir names as `core.worktree`). Any other bare clone is its own
 * root: its parent may hold other clones. A config alone never moves the root.
 */
async function rootFromCommonDir(commonDir: string): Promise<string> {
  if (basename(commonDir) === ".git") return dirname(commonDir);
  const candidates = [dirname(commonDir)];
  const configured = coreWorktree(await readSmall(join(commonDir, "config"), 64 * 1024));
  if (configured) candidates.unshift(resolve(commonDir, configured));
  const realCommon = await realOrSelf(commonDir);
  for (const candidate of candidates) {
    const pointer = /^gitdir:\s*(.+?)\s*$/m.exec((await readSmall(join(candidate, ".git"))) ?? "")?.[1];
    if (pointer && (await realOrSelf(resolve(candidate, pointer))) === realCommon) return candidate;
  }
  return commonDir;
}

/**
 * A removed worktree (`<repo>-worktrees/<branch>`, where Pi Web places them)
 * groups back under its repository when that is still one.
 */
export function inferRemovedWorktree(cwd: string): ProjectInfo | null {
  const parent = dirname(cwd);
  if (!parent.endsWith("-worktrees")) return null;
  const repo = parent.slice(0, -"-worktrees".length);
  if (!repo) return null;
  const isRepo = existsSync(join(repo, ".git")) || ["HEAD", "objects", "refs"].every((n) => existsSync(join(repo, n)));
  return isRepo ? { projectRoot: repo, branch: basename(cwd), isWorktree: true, isTopLevel: true } : null;
}
