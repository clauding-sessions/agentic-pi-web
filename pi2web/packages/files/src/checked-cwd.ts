// The folder a settings request names (`?cwd=`, `{ cwd }`): it decides which
// project settings apply, so it passes the same file scope as `/api/files`.
// Without one, only the global settings count.
import { stat } from "node:fs/promises";
import { FileError } from "./paths.ts";
import type { FileScope } from "./scope.ts";

/** The folder, checked: absolute, allowed, a directory. Undefined when none was given. */
export async function checkedCwd(scope: FileScope, value: string | undefined): Promise<string | undefined> {
  if (!value) return undefined;
  if (!value.startsWith("/") || value.includes("\0")) throw new FileError(400, "cwd must be an absolute path");
  if (!(await scope.allows(value))) throw new FileError(403, "Access denied");
  if (!(await stat(value).then((s) => s.isDirectory(), () => false))) throw new FileError(400, "Not a folder");
  return value;
}
