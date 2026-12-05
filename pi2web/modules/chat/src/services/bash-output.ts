// The full output of a `!` command or a bash tool call that pi cut short:
// pi writes it to `<tmpdir>/pi-bash-<id>.log` and records the path in the
// session (`fullOutputPath`). The page reads it only through a path that the
// session itself names; ported from Pi Web's lib/bash-output.ts.
import { constants } from "node:fs";
import { lstat, open, type FileHandle } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { ServiceError } from "@pi2web/server";
import { findSessionFile, readSessionFile, type SessionEntry } from "@pi2web/session-files";

export const MAX_INLINE_BASH_OUTPUT_BYTES = 5 * 1024 * 1024;

/** The path when it is a pi bash log directly in `tempRoot`, else null. */
export function resolveBashOutputPath(filePath: string, tempRoot: string): string | null {
  const resolved = resolve(filePath);
  if (dirname(resolved) !== resolve(tempRoot)) return null;
  if (!/^pi-bash-[A-Za-z0-9_-]+\.log$/.test(basename(resolved))) return null;
  return resolved;
}

/** Whether a `!` command of the session wrote its output there. */
export function isBashOutputReferenced(entries: SessionEntry[], filePath: string): boolean {
  return entries.some(
    (entry) => entry.type === "message" && entry.message?.role === "bashExecution" && entry.message.fullOutputPath === filePath,
  );
}

/** Opens a regular file, never through a symbolic link. */
export async function openRegularFileNoFollow(filePath: string): Promise<{ handle: FileHandle; size: number }> {
  if (!(await lstat(filePath)).isFile()) throw new Error("not a regular file");
  const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("not a regular file");
    return { handle, size: info.size };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function readUtf8FileWithinLimit(
  filePath: string,
  maxBytes = MAX_INLINE_BASH_OUTPUT_BYTES,
): Promise<{ tooLarge: true; size: number } | { tooLarge: false; content: string; size: number }> {
  const { handle, size } = await openRegularFileNoFollow(filePath);
  try {
    if (size > maxBytes) return { tooLarge: true, size };
    const buffer = Buffer.alloc(size);
    let bytesRead = 0;
    while (bytesRead < size) {
      const { bytesRead: n } = await handle.read(buffer, bytesRead, size - bytesRead, bytesRead);
      if (n === 0) break;
      bytesRead += n;
    }
    return { tooLarge: false, content: buffer.subarray(0, bytesRead).toString("utf8"), size: bytesRead };
  } finally {
    await handle.close();
  }
}

/**
 * The log of a `!` command the session's own file names (pi runs with the
 * server's environment, so its temp directory is ours). Refuses any other path.
 */
export async function sessionBashOutputPath(sessionsDirectory: string, sessionId: string, requested: string): Promise<string> {
  const path = resolveBashOutputPath(requested, tmpdir());
  if (!path) throw new ServiceError("invalid", "Invalid path");
  const file = await findSessionFile(sessionsDirectory, sessionId);
  const entries = file ? (await readSessionFile(file.path).catch(() => undefined))?.entries : undefined;
  if (!entries || !isBashOutputReferenced(entries, path)) throw new ServiceError("forbidden", "Forbidden");
  return path;
}
