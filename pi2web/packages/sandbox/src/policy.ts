// What a sandboxed session's tools may reach. Commands (`bash`, `!`) run in an
// OS sandbox built from this (linux.ts, macos.ts); pi's file tools run inside
// pi and are held to the same rule by fileToolBlock(). The project folder is
// writable; the system stays readable; homes, pi's agent folder (sessions,
// credentials), temp folders and runtime sockets are hidden. The user may
// grant more folders or files (read or write, `folders`); the protected ones
// (pi's folder, the session folder, Pi2Web's state and its bridge socket, and
// folders of service sockets) stay hidden even inside a granted folder, and
// sensitive places (start files, keys, sensitive.ts) stay read-only inside one
// granted for writing unless the user freed them (T8.1/8).
import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { sensitivePaths } from "./sensitive.ts";

export type SandboxPlatform = "linux" | "darwin";

export interface PolicyInput {
  cwd: string;
  home: string;
  /** pi's agent folder (PI_CODING_AGENT_DIR or ~/.pi/agent). */
  agentDir: string;
  /** More folders to hide: the host's temp folders (os.tmpdir(), TMPDIR), pi's session folder. */
  extraHidden: readonly string[];
  network: boolean;
  platform: SandboxPlatform;
  /** Folders the user granted (Settings › Sandbox). Missing ones are skipped. */
  folders?: readonly SandboxFolder[];
  /** More folders hidden even inside a granted one (pi's session folder, Pi2Web's state, the bridge socket's folder). */
  extraProtected?: readonly string[];
  /** Sensitive places the user freed (sensitive.ts): writable in a write grant, or a socket folder reachable in a grant. */
  writableSensitive?: readonly string[];
}

export type FolderAccess = "read" | "write";

export interface SandboxFolder {
  path: string;
  access: FolderAccess;
}

export interface SandboxPolicy {
  platform: SandboxPlatform;
  /** The project folder, through its links: the only writable place. */
  cwd: string;
  /** The project folder as pi names it, when that differs (a link on the way). */
  cwdAlias: string | undefined;
  home: string;
  /** Folders the tools must not see, through their links, shortest first. */
  hidden: string[];
  /** Granted folders through their links, shortest first: a later (inner) one decides inside it. */
  folders: SandboxFolder[];
  /** Hidden again where a granted folder holds them, shortest first. */
  protected: string[];
  /** Sensitive places inside a folder granted for writing, through their links, existing or not: read-only. */
  readOnly: string[];
  /**
   * Folders in a write grant that would hold a sensitive place that does not exist yet: read-only at
   * their top level, so it cannot be created; their entries (`children`) keep the grant's access.
   */
  locked: LockedDir[];
  network: boolean;
  /** The shell commands run in, inside the sandbox. */
  shell: string;
}

export interface LockedDir {
  dir: string;
  /** Its entries when locked (links left out); none when it has too many: then all of it is read-only. */
  children: string[];
}

export class SandboxRefusal extends Error {
  override readonly name = "SandboxRefusal";
}

const SYSTEM_HIDDEN: Record<SandboxPlatform, readonly string[]> = {
  // /run holds the sockets of other services (docker, dbus, the session bus, ssh and gpg agents).
  // Mounted drives and served data are not a project's business either.
  linux: ["/home", "/root", "/tmp", "/var/tmp", "/run", "/var/run", "/mnt", "/media", "/srv"],
  darwin: ["/Users", "/private/tmp", "/private/var/tmp", "/private/var/folders", "/private/var/run", "/Volumes"],
};

// eslint-disable-next-line no-control-regex -- a path with one cannot be written into a profile or shown safely
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Builds the policy, or refuses a folder the sandbox could not keep anything from. */
export function sandboxPolicy(input: PolicyInput): SandboxPolicy {
  for (const path of [input.cwd, input.home, input.agentDir]) {
    if (!isAbsolute(path) || CONTROL.test(path)) throw new SandboxRefusal("The sandbox needs plain absolute paths.");
  }
  const cwd = realPath(input.cwd);
  const home = realPath(input.home);
  const agentDir = realPath(input.agentDir);
  // Writable is the project folder: a folder that holds the home or pi's folder would hand them over.
  if (within(home, cwd) || within(agentDir, cwd) || within(cwd, agentDir)) {
    throw new SandboxRefusal("The sandbox needs a project folder, not your home, pi's folder or a folder above them.");
  }
  const candidates = [...SYSTEM_HIDDEN[input.platform], home, agentDir, ...input.extraHidden];
  const hidden = outermost(directories(candidates));
  const protectedDirs = outermost(directories([agentDir, ...(input.extraProtected ?? [])]));
  if (protectedDirs.some((dir) => within(dir, cwd))) throw new SandboxRefusal("The sandbox needs a project folder that does not hold pi's or Pi2Web's own folders.");
  const folders = grantedFolders(input.folders ?? [], cwd);
  const freed = new Set((input.writableSensitive ?? []).filter((path) => isAbsolute(path) && !CONTROL.test(path)).map(realPath));
  const sensitive = sensitivePaths(input.home, input.platform).filter((place) => !freed.has(realPath(place.path)));
  // A socket folder matters only where a grant holds it; elsewhere it is hidden or out of reach already.
  const sockets = directories(sensitive.filter((place) => place.kind === "socket").map((place) => place.path)).filter((dir) => folders.some((folder) => within(dir, folder.path)));
  const writeGranted = (path: string) => folders.findLast((folder) => within(path, folder.path))?.access === "write";
  const readOnly = [...new Set(sensitive.filter((place) => place.kind === "readOnly").map((place) => realPath(place.path)))].filter((path) => writeGranted(path) && !within(path, cwd));
  return {
    platform: input.platform,
    cwd,
    cwdAlias: resolve(input.cwd) === cwd ? undefined : resolve(input.cwd),
    home: resolve(input.home),
    hidden,
    folders,
    protected: outermost([...protectedDirs, ...sockets]),
    readOnly,
    locked: lockedDirs(readOnly),
    network: input.network,
    shell: ["/bin/bash", "/usr/bin/bash", "/bin/sh"].find((path) => existsSync(path) && !hidden.some((dir) => within(realPath(path), dir))) ?? "/bin/sh",
  };
}

const MAX_LOCKED_CHILDREN = 500;

/** For each sensitive place that does not exist: the nearest folder that does, and its entries. */
function lockedDirs(readOnly: readonly string[]): LockedDir[] {
  const dirs = new Set<string>();
  for (const path of readOnly) {
    if (existsSync(path)) continue;
    let dir = dirname(path);
    while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
    dirs.add(dir);
  }
  return outermost([...dirs]).map((dir) => {
    let entries: string[] = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true }).filter((entry) => !entry.isSymbolicLink()).map((entry) => join(dir, entry.name));
    } catch {
      // Unreadable: all of it read-only.
    }
    return { dir, children: entries.length > MAX_LOCKED_CHILDREN ? [] : entries };
  });
}

function directories(paths: readonly string[]): string[] {
  return [...new Set(paths.filter((path) => isAbsolute(path) && !CONTROL.test(path) && isDirectory(path)).map(realPath))].filter((path) => path !== sep);
}

/** Shortest first, without the ones an earlier one holds. */
function outermost(paths: readonly string[]): string[] {
  return [...paths].sort((a, b) => a.length - b.length).filter((path, i, all) => !all.slice(0, i).some((outer) => within(path, outer)));
}

/**
 * The granted folders and files that exist, through their links, shortest first. A folder
 * that is `/` or the project itself is left out (the system is readable, the
 * project writable anyway); for a path granted twice the last entry wins.
 */
function grantedFolders(folders: readonly SandboxFolder[], cwd: string): SandboxFolder[] {
  const byPath = new Map<string, FolderAccess>();
  for (const folder of folders) {
    if (!isAbsolute(folder.path) || CONTROL.test(folder.path) || !(isDirectory(folder.path) || isFile(folder.path))) continue;
    const path = realPath(folder.path);
    if (path === sep || within(path, cwd)) continue;
    byPath.delete(path);
    byPath.set(path, folder.access === "write" ? "write" : "read");
  }
  return [...byPath].map(([path, access]) => ({ path, access })).sort((a, b) => a.path.length - b.path.length);
}

/** The granted folder that decides for `path` (the innermost one holding it). */
export function grantFor(policy: SandboxPolicy, path: string): SandboxFolder | undefined {
  return policy.folders.findLast((folder) => within(path, folder.path));
}

/** True when `path` is `dir` or inside it. */
export function within(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

function isDirectory(path: string): boolean {
  try {
    // A link (macOS /tmp, Linux /var/run) is followed: its target is what is hidden.
    return lstatSync(path).isSymbolicLink() ? lstatSync(realpathSync(path)).isDirectory() : lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The path through its links: the nearest part that exists, resolved, with the rest after it. */
export function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realPath(parent), basename(path));
  }
}

const READ_TOOLS = new Set(["read"]);
const SEARCH_TOOLS = new Set(["ls", "grep", "find"]);
const WRITE_TOOLS = new Set(["write", "edit"]);
const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/** A file tool's path as pi reads it (pi's `resolveToCwd`): odd spaces, a leading `@`, `~` and `file://`. */
export function piPath(input: string, cwd: string, home: string): string {
  let path = input.replace(UNICODE_SPACES, " ");
  if (path.startsWith("@")) path = path.slice(1);
  if (path === "~") path = home;
  else if (path.startsWith("~/")) path = join(home, path.slice(2));
  if (path.startsWith("file://")) {
    try {
      path = fileURLToPath(path);
    } catch {
      // pi refuses it too.
    }
  }
  return resolve(cwd, path);
}

/**
 * Why pi's own file tool must not run on `path` in a sandboxed session, or
 * undefined. Other tools are not file tools and pass (their own rules apply).
 * `cwd` is the session folder as pi resolves relative paths against it.
 */
export function fileToolBlock(policy: SandboxPolicy, toolName: string, path: string | undefined, cwd: string): string | undefined {
  if (!READ_TOOLS.has(toolName) && !SEARCH_TOOLS.has(toolName) && !WRITE_TOOLS.has(toolName)) return undefined;
  const written = piPath(path || ".", cwd, policy.home);
  // Both as written and through its links: a link must not lead somewhere else.
  const forms = [written, realPath(written)];
  const inProject = (p: string) => within(p, policy.cwd) || (policy.cwdAlias !== undefined && within(p, policy.cwdAlias));
  const isProtected = (p: string) => policy.protected.some((dir) => within(p, dir));
  if (WRITE_TOOLS.has(toolName)) {
    const sensitive = (p: string) => policy.readOnly.some((dir) => within(p, dir));
    const writable = (p: string) => inProject(p) || (!isProtected(p) && !sensitive(p) && grantFor(policy, p)?.access === "write");
    return forms.every(writable) ? undefined : OUTSIDE_WRITE;
  }
  const hiddenAt = (p: string) => !inProject(p) && (isProtected(p) || (policy.hidden.some((dir) => within(p, dir)) && !grantFor(policy, p)));
  if (forms.some(hiddenAt)) return HIDDEN;
  // A search from above a hidden folder would walk into it.
  const below = [...policy.hidden, ...policy.protected];
  if (SEARCH_TOOLS.has(toolName) && forms.some((p) => !inProject(p) && below.some((dir) => within(dir, p) && hiddenAt(dir)))) return HIDDEN;
  return undefined;
}

const OUTSIDE_WRITE = "This session runs in a sandbox: tools may only change files inside the project folder and the folders granted for writing (start files, keys and similar places in them stay read-only).";
const HIDDEN = "This session runs in a sandbox: this location is hidden from its tools.";

