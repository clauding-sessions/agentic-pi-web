// Path primitives for Linux and macOS (Pi2Web runs nowhere else): POSIX
// separators, case-sensitive comparison. A macOS disk may be case-insensitive;
// there the canonical checks (realpath) still decide, never string equality.
import { realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { ClientError } from "@pi2web/shared/client-error";

/** A refusal of a file operation; the server answers it with its status. */
export class FileError extends ClientError {
  override name = "FileError";
}

/**
 * Whether `target` has a `..` segment. Authorization collapses `..` before it
 * follows links, the filesystem after: `root/link/..` names the folder that
 * holds the link's target, which may be outside every root (Pi Web #748).
 */
export function hasParentSegment(target: string): boolean {
  return target.split("/").includes("..");
}

/** Lexical containment, both sides resolved: `root` itself or anything below it. */
export function isWithin(target: string, root: string): boolean {
  const t = resolve(target);
  const r = resolve(root);
  if (t === r) return true;
  return t.startsWith(r.endsWith(sep) ? r : r + sep);
}

/** Two paths name the same place lexically (separators and trailing slashes aside). Links are the caller's to resolve. */
export function samePath(a: string, b: string): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return resolve(normalize(a)) === resolve(normalize(b));
}

/**
 * The absolute path a `/api/files/<segments>` request names. Each segment is
 * percent-decoded on its own, so an encoded slash (`a%2F..%2Fb`) is refused
 * instead of becoming two segments, and so are `.`, `..` and NUL.
 */
export function pathFromSegments(rawSegments: readonly string[]): string {
  const segments: string[] = [];
  for (const raw of rawSegments) {
    if (raw === "") continue;
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      throw new FileError(400, "Invalid path");
    }
    if (segment === "." || segment === ".." || segment.includes("/") || segment.includes("\0")) {
      throw new FileError(403, "Access denied");
    }
    segments.push(segment);
  }
  return `/${segments.join("/")}`;
}

/** An absolute path from a query or body: no `..` segment, no NUL. */
export function checkedAbsolutePath(value: string): string {
  if (!isAbsolute(value) || value.includes("\0")) throw new FileError(400, "Path must be absolute");
  if (hasParentSegment(value)) throw new FileError(403, "Access denied");
  return value;
}

/**
 * One path with every link in it that exists resolved, the missing remainder
 * kept as written. `/tmp` and `/var/folders/…` are links on macOS, so a folder
 * reached through one is the same place as what git names it.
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

/** The real path, or undefined when it does not exist. */
export async function realOrUndefined(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch {
    return undefined;
  }
}
