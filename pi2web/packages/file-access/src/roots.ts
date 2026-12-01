// The folders the file API may read and write in, and the one check every
// path passes (PLAN.md §8 E18, S7).
//
// What the list means: it is not a wall against the logged-in user, who can
// pick any folder as a project and whose pi runs any command. It keeps what
// the page reads by itself to the folders the user works in, so content
// (a link committed to a repository, a path in a transcript) cannot make the
// file API reach further without the user's explicit choice.
//
// The check: an absolute path without `..` segments whose real path (links
// resolved) lies inside the real path of a root. Only the canonical answer
// counts, since a link may lead out of a root, or from one root into another.
import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

export class FileAccessError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 413 | 415;
  constructor(status: FileAccessError["status"], message: string) {
    super(message);
    this.status = status;
  }
}

export const accessDenied = () => new FileAccessError(403, "Access denied");

/**
 * Whether `target` has a `..` segment. Resolving collapses `..` before links
 * are followed while the filesystem applies it after, so `root/link/..` would
 * check as `root` but open the folder holding the link's target.
 */
export function hasParentSegment(target: string): boolean {
  return target.split("/").includes("..");
}

/** Lexical containment of two absolute paths. */
export function isWithin(target: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

/** A path a client may name: absolute, no NUL, no `..` segment. */
export function isPlainAbsolutePath(target: string): boolean {
  return isAbsolute(target) && !target.includes("\0") && !hasParentSegment(target);
}

const realOrUndefined = (path: string) => realpath(path).catch(() => undefined);

/** The real path of `target`, or of its nearest existing ancestor joined with the rest. */
export async function resolveExisting(target: string): Promise<string | undefined> {
  const rest: string[] = [];
  for (let dir = resolve(target); ; dir = dirname(dir)) {
    const real = await realOrUndefined(dir);
    if (real !== undefined) return rest.length ? resolve(real, ...rest.reverse()) : real;
    if (dirname(dir) === dir) return undefined;
    rest.push(basename(dir));
  }
}

export class FileRoots {
  private readonly extra = new Set<string>();
  private readonly base: () => Promise<Iterable<string>>;

  /** `base`: the folders derived from elsewhere (session folders, a runner's configured list). */
  constructor(base: () => Promise<Iterable<string>>) {
    this.base = base;
  }

  /** A folder the user chose (a picked project, a worktree, an allowed link); kept until the server stops. */
  allow(root: string): void {
    if (isAbsolute(root)) this.extra.add(resolve(root));
  }

  async list(): Promise<string[]> {
    const roots = new Set(this.extra);
    for (const root of await this.base()) if (root && isAbsolute(root)) roots.add(resolve(root));
    return [...roots];
  }

  /** The roots' real paths (roots that are gone are left out). */
  async realRoots(roots?: readonly string[]): Promise<string[]> {
    const real = await Promise.all((roots ?? (await this.list())).map(realOrUndefined));
    return [...new Set(real.filter((r): r is string => r !== undefined))];
  }

  /**
   * The real path of `target` when it lies inside a root, else undefined. A
   * target that does not exist is placed by its nearest existing ancestor.
   * The roots holding it lexically are tried first: the usual case costs one
   * `realpath` per root that matters, not one per root.
   */
  async locate(target: string, roots?: readonly string[]): Promise<string | undefined> {
    if (!isPlainAbsolutePath(target)) return undefined;
    const real = await resolveExisting(target);
    if (real === undefined) return undefined;
    const all = roots ?? (await this.list());
    const ordered = [...all.filter((r) => isWithin(target, r)), ...all.filter((r) => !isWithin(target, r))];
    for (const root of ordered) {
      const realRoot = await realOrUndefined(root);
      if (realRoot !== undefined && isWithin(real, realRoot)) return real;
    }
    return undefined;
  }
}
