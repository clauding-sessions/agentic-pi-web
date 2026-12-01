// Authorization of a path the browser asks for (S7, docs/file-access.md).
// Twice: lexically on the path as asked, then on its real path against the
// real roots, so a link inside a project cannot lead outside it. A file the
// session mentions (session-references.ts) skips both, read-only.
import { realpathSync, statSync, type Stats } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { FileError } from "./errors.ts";
import { hasParentSegment, isWithinRoots, realPathWithinRoots } from "./paths.ts";

export interface AuthorizedPath {
  /** The path as asked. */
  path: string;
  /** Its real path, links resolved; undefined when it does not exist. */
  real: string | undefined;
  /** `stat` of the path (links followed); undefined when it does not exist. */
  stat: Stats | undefined;
  /** Allowed only because the session mentions it: read-only, never listed. */
  byReference: boolean;
}

export interface AuthorizeOptions {
  /** Whether the session the viewer came from mentions this path; asked only outside the roots. */
  isReferenced?: (path: string) => Promise<boolean>;
  /** A watch may wait for a file that does not exist yet; its folder is checked instead. */
  allowMissing?: boolean;
}

export async function authorizePath(path: string, roots: Set<string>, options: AuthorizeOptions = {}): Promise<AuthorizedPath> {
  if (!isAbsolute(path) || hasParentSegment(path) || path.includes("\0")) throw new FileError(403, "Access denied");
  const byRoot = isWithinRoots(path, roots);
  const byReference = !byRoot && (await options.isReferenced?.(path)) === true;
  if (!byRoot && !byReference) throw new FileError(403, "Access denied");

  let stat: Stats | undefined;
  try {
    stat = statSync(path);
  } catch {
    if (!options.allowMissing) throw new FileError(404, "Not found");
  }
  if (byReference) {
    return { path, real: stat ? realOrUndefined(path) : undefined, stat, byReference };
  }
  if (stat) {
    const real = realPathWithinRoots(path, roots);
    if (real === undefined) throw new FileError(403, "Access denied");
    return { path, real, stat, byReference };
  }
  if (realPathWithinRoots(dirname(path), roots) === undefined) throw new FileError(403, "Access denied");
  return { path, real: undefined, stat: undefined, byReference };
}

function realOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}
