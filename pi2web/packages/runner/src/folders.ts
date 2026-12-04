// The allowed folders (PLAN §7.4.7): sessions start only in one of them or a
// folder inside one. Both sides are resolved through links first, so a link
// inside an allowed folder does not lead out of it. The limit is where pi
// works, not what bash reaches; that is the sandbox's part.
import { stat } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { isWithin, realOrUndefined } from "@pi2web/files";

export type FolderCheck = { ok: true; path: string } | { ok: false; message: string };

/** `cwd` as a real path inside one of `folders`, or why not. */
export async function checkFolder(cwd: string, folders: readonly string[]): Promise<FolderCheck> {
  if (folders.length === 0) return { ok: false, message: "No folder is allowed on this PC; add one there with pi2web-runner folders add." };
  const real = await realOrUndefined(cwd);
  if (!real || !(await stat(real)).isDirectory()) return { ok: false, message: "The folder does not exist on the remote PC." };
  for (const folder of folders) {
    const root = await realOrUndefined(folder);
    if (root && isWithin(real, root)) return { ok: true, path: real };
  }
  return { ok: false, message: "The folder is not one of the allowed folders of the remote PC." };
}

/** A folder for the settings: absolute, existing, a directory, links resolved. */
export function allowedFolder(path: string, base = process.cwd()): string {
  const real = realpathSync(resolve(base, path));
  return real;
}
