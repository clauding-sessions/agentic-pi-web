// "Allow browsing" on a directory link that leads outside the allowed folders.
// Repository content must never widen the folders on its own: this is reached
// only from the user's click, grants no more than picking that folder as a
// project would, and only while the link still points where the user was shown.
import { lstat, realpath, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { FileAccessError, accessDenied, isPlainAbsolutePath, isWithin, type FileRoots } from "./roots.ts";

/** The target to allow, and whether it already is. Throws FileAccessError. */
export async function approveLinkedDirectory(
  linkPath: string,
  expectedTarget: string,
  roots: FileRoots,
): Promise<{ target: string; alreadyAllowed: boolean }> {
  if (!isPlainAbsolutePath(linkPath)) throw accessDenied();
  const link = resolve(linkPath);
  const all = await roots.list();
  // The link must sit in an allowed folder, links on the way resolved: one
  // reached through another link that was never allowed does not qualify.
  if (!all.some((root) => isWithin(link, root)) || (await roots.locate(dirname(link), all)) === undefined) throw accessDenied();
  const linkStat = await lstat(link).catch(() => undefined);
  if (!linkStat) throw new FileAccessError(404, "Not found");
  if (!linkStat.isSymbolicLink()) throw new FileAccessError(400, "Not a linked directory");
  const target = await realpath(link).catch(() => undefined);
  if (target === undefined) throw new FileAccessError(404, "Link target not found");
  if (!(await stat(target)).isDirectory()) throw new FileAccessError(400, "Not a linked directory");
  // The link may point elsewhere since it was listed.
  if (target !== resolve(expectedTarget)) throw new FileAccessError(409, "Link target changed; refresh the file list");
  const realRoots = await roots.realRoots(all);
  return { target, alreadyAllowed: realRoots.some((root) => isWithin(target, root)) };
}
