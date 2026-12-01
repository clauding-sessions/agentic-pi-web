// Directory links that lead outside the allowed folders. The listing shows
// them with their target, but nothing beneath them opens until the operator
// allows that target with a click (#748 in Pi Web). Repository content never
// widens the allowed folders on its own.
import { lstatSync, realpathSync, statSync, type Dirent } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { FileError } from "./errors.ts";
import { isExistingWithinRoots, isWithinRoots, realRoots as resolveRealRoots, samePath } from "./paths.ts";

/** The real target of a directory link outside the real roots, or null when it is browsable as it is. */
export function outsideLinkTarget(linkPath: string, realRoots: Set<string>): string | null {
  let target: string;
  try {
    target = realpathSync(linkPath);
  } catch {
    return null;
  }
  return isWithinRoots(target, realRoots) ? null : target;
}

/**
 * Whether allowing `target` would also open a project or the home folder, as
 * a link to `/`, `~` or a parent of the project would. Such a link can arrive
 * with a cloned repository, so the explorer asks again before allowing it.
 */
function enclosesProjectOrHome(target: string, realRoots: Set<string>): boolean {
  const enclosed = [...realRoots];
  try {
    enclosed.push(realpathSync(homedir()));
  } catch {
    // No home folder to protect.
  }
  return enclosed.some((candidate) => isWithinRoots(candidate, [target]));
}

/**
 * Adds `outsideLinkTarget` to listed folders that lead outside the roots.
 * The listed folder itself passed the real-path check, so only an entry that
 * is a folder through `stat` alone (a link) can lead outside.
 */
export function withOutsideLinkTargets<T extends { name: string; isDir: boolean }>(
  directory: string,
  entries: T[],
  dirents: Pick<Dirent, "name" | "isDirectory">[],
  roots: Set<string>,
): Array<T & { outsideLinkTarget?: string; outsideLinkEncloses?: true }> {
  const statDirectories = new Set(dirents.filter((d) => !d.isDirectory()).map((d) => d.name));
  let real: Set<string> | undefined;
  return entries.map((entry) => {
    if (!entry.isDir || !statDirectories.has(entry.name)) return entry;
    real ??= resolveRealRoots(roots);
    const target = outsideLinkTarget(join(directory, entry.name), real);
    if (!target) return entry;
    return enclosesProjectOrHome(target, real)
      ? { ...entry, outsideLinkTarget: target, outsideLinkEncloses: true as const }
      : { ...entry, outsideLinkTarget: target };
  });
}

/**
 * Checks the operator's request to browse a link's target and returns that
 * target. It grants no more than choosing that folder for a new session
 * would. The link must sit in a folder inside the roots after resolving
 * links, and its target must still be the one the listing showed.
 */
export function checkLinkedDirectory(
  requestedPath: string,
  expectedTarget: string,
  roots: Set<string>,
): { target: string; alreadyAllowed: boolean } {
  const linkPath = resolve(requestedPath);
  if (!isWithinRoots(linkPath, roots) || !isExistingWithinRoots(dirname(linkPath), roots)) {
    throw new FileError(403, "Access denied");
  }
  let isLink: boolean;
  try {
    isLink = lstatSync(linkPath).isSymbolicLink();
  } catch {
    throw new FileError(404, "Not found");
  }
  if (!isLink) throw new FileError(400, "Not a linked folder");
  let target: string;
  try {
    target = realpathSync(linkPath);
  } catch {
    throw new FileError(404, "Link target not found");
  }
  let isDirectory: boolean;
  try {
    isDirectory = statSync(target).isDirectory();
  } catch {
    throw new FileError(404, "Link target not found");
  }
  if (!isDirectory) throw new FileError(400, "Not a linked folder");
  // The link may point elsewhere since it was listed.
  if (!samePath(target, expectedTarget)) throw new FileError(409, "Link target changed; refresh the file list");
  return { target, alreadyAllowed: isWithinRoots(target, resolveRealRoots(roots)) };
}
