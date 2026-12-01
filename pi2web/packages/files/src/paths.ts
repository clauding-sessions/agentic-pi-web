// Path rules for the allowed folders. Linux and macOS only (PLAN §1), so one
// path form: absolute, `/`-separated, case-sensitive by string. Containment
// is decided twice where it matters: lexically on the path as asked, and on
// the real path once links are resolved, against the real roots.
// `fs` as an object: a test counts the `realpathSync` calls.
import fs from "node:fs";
import { isAbsolute, normalize, resolve, sep } from "node:path";

/** Whether `target` is `root` or below it, lexically (no filesystem access). */
export function isWithinRoot(target: string, root: string): boolean {
  const normalized = resolve(target);
  const normalizedRoot = resolve(root);
  const rootWithSep = normalizedRoot.endsWith(sep) ? normalizedRoot : normalizedRoot + sep;
  return normalized === normalizedRoot || normalized.startsWith(rootWithSep);
}

export function isWithinRoots(target: string, roots: Iterable<string>): boolean {
  for (const root of roots) if (isWithinRoot(target, root)) return true;
  return false;
}

/**
 * Whether `target` has a `..` segment. `realpath` collapses `..` before it
 * follows links, while the filesystem applies it after, so `root/link/..`
 * authorizes as `root` but opens the folder holding the link's target.
 */
export function hasParentSegment(target: string): boolean {
  return target.split("/").includes("..");
}

function realOrUndefined(path: string): string | undefined {
  try {
    return fs.realpathSync(path);
  } catch {
    return undefined;
  }
}

/** The roots after resolving links; roots that no longer exist drop out. */
export function realRoots(roots: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const root of roots) {
    const real = realOrUndefined(root);
    if (real !== undefined) out.add(real);
  }
  return out;
}

/** The real path of an existing `target` when it lies in a real root; undefined otherwise. */
export function realPathWithinRoots(target: string, roots: Iterable<string>): string | undefined {
  if (!isAbsolute(target) || hasParentSegment(target)) return undefined;
  const real = realOrUndefined(target);
  if (real === undefined) return undefined;
  // The roots holding the target lexically first: usually the first one answers.
  const later: string[] = [];
  for (const root of roots) {
    if (!isWithinRoot(target, root)) later.push(root);
    else {
      const realRoot = realOrUndefined(root);
      if (realRoot !== undefined && isWithinRoot(real, realRoot)) return real;
    }
  }
  // A link inside one root may land in another.
  for (const root of later) {
    const realRoot = realOrUndefined(root);
    if (realRoot !== undefined && isWithinRoot(real, realRoot)) return real;
  }
  return undefined;
}

export function isExistingWithinRoots(target: string, roots: Iterable<string>): boolean {
  return realPathWithinRoots(target, roots) !== undefined;
}

/** Lexical equality, ignoring trailing slashes. Resolve links first where they matter. */
export function samePath(a: string, b: string): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const strip = (p: string) => {
    const n = normalize(p);
    return n.length > 1 && n.endsWith("/") ? n.slice(0, -1) : n;
  };
  return strip(a) === strip(b);
}

/**
 * The absolute path a `/api/files/<path>` URL names. Each segment arrives
 * decoded; an encoded slash inside one stays a slash, which is why callers
 * still refuse `..` segments afterwards.
 */
export function filePathFromSegments(rest: string): string {
  return "/" + rest.replace(/^\/+/, "");
}
