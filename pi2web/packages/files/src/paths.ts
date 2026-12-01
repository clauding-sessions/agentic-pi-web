// Path rules every file check shares (from Pi Web's lib/path-security.ts and
// lib/paths.ts, without Windows: Pi2Web runs on Linux and macOS).
//
// Containment is decided twice: lexically (cheap, before touching the disk)
// and canonically (after `realpath`), because a link inside a root can lead
// anywhere. Only the canonical answer grants access to an existing path.
import { realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { dirname, join, normalize, relative, resolve, sep } from "node:path";

/** `target` is `root` or inside it, lexically (`..` collapsed). */
export function isPathWithinRoot(target: string, root: string): boolean {
  const normalized = resolve(target);
  const normalizedRoot = resolve(root);
  const rootWithSep = normalizedRoot.endsWith(sep) ? normalizedRoot : normalizedRoot + sep;
  return normalized === normalizedRoot || normalized.startsWith(rootWithSep);
}

export function isPathWithinRoots(target: string, roots: Iterable<string>): boolean {
  for (const root of roots) if (isPathWithinRoot(target, root)) return true;
  return false;
}

/**
 * Whether `target` has a `..` segment. `realpath` collapses `..` before it
 * follows links, while the filesystem applies it after, so `root/link/..`
 * authorizes as `root` but opens the folder holding the link's target.
 * Paths from a query or a body reach the checks verbatim, so they refuse it.
 */
export function hasParentDirectorySegment(target: string): boolean {
  return target.split("/").includes("..");
}

async function realOrUndefined(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch {
    return undefined;
  }
}

/** The roots after resolving links; roots that are gone drop out. */
export async function resolveRealRoots(roots: Iterable<string>): Promise<Set<string>> {
  const real = await Promise.all([...roots].map(realOrUndefined));
  return new Set(real.filter((root): root is string => root !== undefined));
}

/**
 * Whether the existing `target` lies inside a root once every link is
 * resolved on both sides. The roots holding the target lexically are tried
 * first; the rest still are, since a link can land in another root.
 */
export async function isExistingPathWithinRoots(target: string, roots: Iterable<string>): Promise<boolean> {
  if (hasParentDirectorySegment(target)) return false;
  const realTarget = await realOrUndefined(target);
  if (realTarget === undefined) return false;
  const ordered = [...roots].sort((a, b) => Number(isPathWithinRoot(target, b)) - Number(isPathWithinRoot(target, a)));
  for (const root of ordered) {
    const realRoot = await realOrUndefined(root);
    if (realRoot !== undefined && isPathWithinRoot(realTarget, realRoot)) return true;
  }
  return false;
}

function trimTrailingSlash(path: string): string {
  const normalized = normalize(path);
  return normalized.length > 1 && normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

/** Two paths name the same place lexically (links are the caller's business). */
export function samePath(a: string, b: string): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return trimTrailingSlash(a) === trimTrailingSlash(b);
}

/**
 * `target` with every link in its existing part resolved and the missing rest
 * kept as written: `/tmp` is a link on macOS, and git names the real path.
 */
export function resolveExistingPath(target: string): string {
  const absolute = resolve(target);
  let candidate = absolute;
  for (;;) {
    try {
      return join(realpathSync(candidate), relative(candidate, absolute));
    } catch {
      const parent = dirname(candidate);
      if (parent === candidate) return absolute;
      candidate = parent;
    }
  }
}

/**
 * The absolute path a `/api/files/<path>` URL names. The router has decoded
 * each segment; an encoded slash inside one (`a%2F..%2Fb`) is refused by the
 * `..` check later, as a literal `..` is dropped by URL parsing.
 */
export function filePathFromApiPath(rest: string): string {
  return "/" + rest.replace(/^\/+/, "");
}
