// Opening what a request names, after the scope's checks.
import { constants, type Stats } from "node:fs";
import { open, stat, type FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import { FileError } from "./paths.ts";
import type { FileScope } from "./scope.ts";

/**
 * Opens a regular file for reading. `O_NONBLOCK`: a named pipe in a project
 * must not hang the request (it is refused once open, as anything else that
 * is not a regular file). Outside the roots only when the scope reads there.
 */
export async function openFileForRead(scope: FileScope, filePath: string): Promise<{ handle: FileHandle; info: Stats }> {
  if (!scope.options.readOutsideRoots && !(await scope.allows(filePath))) throw new FileError(403, "Access denied");
  let handle: FileHandle;
  try {
    handle = await open(filePath, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw new FileError(404, "Not found");
    if (code === "EACCES" || code === "EPERM") throw new FileError(403, "Permission denied");
    throw new FileError(400, "Not a file");
  }
  const info = await handle.stat();
  if (!info.isFile()) {
    await handle.close();
    throw new FileError(400, "Not a file");
  }
  return { handle, info };
}

/** A folder to list: inside the roots, lexically and once links are resolved. */
export async function checkListableDirectory(scope: FileScope, directory: string): Promise<void> {
  if (!(await scope.allows(directory))) {
    let exists = true;
    await stat(directory).catch(() => (exists = false));
    // A folder that is gone answers 404 only inside the roots; outside, nothing is told.
    const roots = await scope.roots();
    if (!exists && roots.some((root) => directory === root || directory.startsWith(`${root}/`))) throw new FileError(404, "Not found");
    throw new FileError(403, "Access denied");
  }
  const info = await stat(directory);
  if (!info.isDirectory()) throw new FileError(400, "Not a folder");
}

/** A file to watch, which may not exist yet: its folder decides. */
export async function checkWatchable(scope: FileScope, filePath: string): Promise<Stats | undefined> {
  const info = await stat(filePath).catch(() => undefined);
  if (info && !info.isFile()) throw new FileError(400, "Not a file");
  if (!scope.options.readOutsideRoots && !(await scope.allows(info ? filePath : dirname(filePath)))) throw new FileError(403, "Access denied");
  if (!info && !(await stat(dirname(filePath)).catch(() => undefined))?.isDirectory()) throw new FileError(404, "Not found");
  return info;
}
