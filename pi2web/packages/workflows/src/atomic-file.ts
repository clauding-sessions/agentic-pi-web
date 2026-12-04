// Workflow files and the credential key are replaced atomically and never readable by others.

import { randomUUID } from "node:crypto";
import { renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * Replace a file atomically: the bytes land in a sibling temp file that is then
 * renamed onto the destination, so a process killed mid-write leaves the old
 * file whole. The caller must create the parent directory first.
 */
function writeFileAtomicSync(path: string, contents: string, mode: number): void {
  const tempPath = join(dirname(path), `.${basename(path)}-${randomUUID()}.tmp`);
  try {
    // `wx`: nothing already at the temporary path is written through.
    writeFileSync(tempPath, contents, { encoding: "utf8", flag: "wx", mode, flush: true });
    renameSync(tempPath, path);
  } catch (error) {
    // The rename did not happen: remove the temporary file, keep the original error.
    try {
      unlinkSync(tempPath);
    } catch {
      // Already gone, or never created.
    }
    throw error;
  }
}

/**
 * Replace a file atomically without exposing credentials through default
 * process permissions. The caller must create the parent directory first.
 */
export function writePrivateFileAtomicSync(path: string, contents: string): void {
  writeFileAtomicSync(path, contents, 0o600);
}
