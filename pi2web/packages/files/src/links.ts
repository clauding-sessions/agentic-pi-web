// Allowing the target of a folder link that leads outside the roots. Content
// of a repository must never widen the roots on its own, so this is reached
// only from the user's click in the explorer, and only for the target the
// listing showed them.
import { lstat, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { FileError, realOrUndefined } from "./paths.ts";
import type { FileScope } from "./scope.ts";
import { withinAny } from "./scope.ts";

/** The target to add to the roots; already allowed when a root holds it. */
export async function approveLinkTarget(
  scope: FileScope,
  requestedPath: string,
  expectedTarget: string,
): Promise<{ target: string; alreadyAllowed: boolean }> {
  const linkPath = resolve(requestedPath);
  // The link's own folder must be inside the roots once links are resolved:
  // a link reached through another link that was never allowed does not count.
  const roots = await scope.roots();
  if (!withinAny(linkPath, roots) || !(await scope.containsExisting(dirname(linkPath), roots))) {
    throw new FileError(403, "Access denied");
  }
  const info = await lstat(linkPath).catch(() => fail(404, "Not found"));
  if (!info.isSymbolicLink()) throw new FileError(400, "Not a linked folder");
  const target = await realOrUndefined(linkPath);
  if (!target) throw new FileError(404, "Link target not found");
  if (!(await stat(target)).isDirectory()) throw new FileError(400, "Not a linked folder");
  // The link may point elsewhere since it was listed.
  if (target !== resolve(expectedTarget)) throw new FileError(409, "Link target changed; refresh the file list");
  return { target, alreadyAllowed: withinAny(target, await scope.realRoots()) };
}

function fail(status: FileError["status"], message: string): never {
  throw new FileError(status, message);
}
