// Directory links that lead outside the allow-list (from Pi Web's
// lib/linked-directory.ts). Such a link is listed, but everything beneath it is
// refused until the user allows its target: repository content must never
// widen the list on its own, since a link committed to a cloned repository
// could point at `~/.ssh` or `/`.
import { lstatSync, realpathSync, statSync, type Dirent, type Stats } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isExistingPathWithinRoots, isPathWithinRoots, resolveRealRoots, samePath } from "./paths.ts";

function realOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/** Whether allowing `target` would also open a project or the home folder (a link to `/` or `~`). */
function enclosesProjectOrHome(target: string, realRoots: Set<string>): boolean {
  const enclosed = [...realRoots];
  const home = realOrNull(homedir());
  if (home) enclosed.push(home);
  return enclosed.some((candidate) => isPathWithinRoots(candidate, [target]));
}

/** The real target of a directory link that leads outside `realRoots`; null when it stays inside or is gone. */
export function getOutsideLinkTarget(linkPath: string, realRoots: Set<string>): string | null {
  const target = realOrNull(linkPath);
  return !target || isPathWithinRoots(target, realRoots) ? null : target;
}

export interface ListedEntry {
  name: string;
  isDir: boolean;
}

/**
 * Adds `outsideLinkTarget` to the listed directories that lead outside the
 * roots. The listed folder was authorized after resolving links, so only an
 * entry that is a directory through `stat` alone (a link) can lead outside.
 */
export async function withOutsideLinkTargets<T extends ListedEntry>(
  directory: string,
  entries: T[],
  dirents: Pick<Dirent, "name" | "isDirectory">[],
  roots: Iterable<string>,
): Promise<Array<T & { outsideLinkTarget?: string; outsideLinkEncloses?: true }>> {
  const statDirectories = new Set(dirents.filter((d) => !d.isDirectory()).map((d) => d.name));
  let realRoots: Set<string> | undefined;
  const out: Array<T & { outsideLinkTarget?: string; outsideLinkEncloses?: true }> = [];
  for (const entry of entries) {
    if (!entry.isDir || !statDirectories.has(entry.name)) {
      out.push(entry);
      continue;
    }
    realRoots ??= await resolveRealRoots(roots);
    const target = getOutsideLinkTarget(join(directory, entry.name), realRoots);
    if (!target) out.push(entry);
    else if (enclosesProjectOrHome(target, realRoots)) out.push({ ...entry, outsideLinkTarget: target, outsideLinkEncloses: true });
    else out.push({ ...entry, outsideLinkTarget: target });
  }
  return out;
}

export type LinkedDirectoryApproval =
  | { ok: true; target: string; alreadyAllowed: boolean }
  | { ok: false; status: 400 | 403 | 404 | 409; error: string };

/**
 * Checks the user's request to browse a directory link's target. The link
 * must sit in a folder that is inside the roots after resolving links, and
 * still point where the listing showed. It grants no more than choosing that
 * folder as a project would.
 */
export async function checkLinkedDirectoryApproval(
  requestedPath: string,
  expectedTarget: string,
  roots: Iterable<string>,
): Promise<LinkedDirectoryApproval> {
  const linkPath = resolve(requestedPath);
  if (!isPathWithinRoots(linkPath, roots) || !(await isExistingPathWithinRoots(dirname(linkPath), roots))) {
    return { ok: false, status: 403, error: "Access denied" };
  }
  let linkStat: Stats;
  try {
    linkStat = lstatSync(linkPath);
  } catch {
    return { ok: false, status: 404, error: "Not found" };
  }
  if (!linkStat.isSymbolicLink()) return { ok: false, status: 400, error: "Not a linked directory" };
  let target: string;
  try {
    target = realpathSync(linkPath);
    if (!statSync(target).isDirectory()) return { ok: false, status: 400, error: "Not a linked directory" };
  } catch {
    return { ok: false, status: 404, error: "Link target not found" };
  }
  // The link may have been pointed elsewhere since it was listed.
  if (!samePath(target, expectedTarget)) return { ok: false, status: 409, error: "Link target changed; refresh the file list" };
  return { ok: true, target, alreadyAllowed: isPathWithinRoots(target, await resolveRealRoots(roots)) };
}
