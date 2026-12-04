// Key and state files only their owner can read: a `0700` folder, `0600`
// files written atomically (a temporary file, then rename), never following a
// link another user planted. The same rules as the server's secrets.ts, here
// without the server, because the runner uses them too.
import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import type { z } from "zod";

export class InsecureFileError extends Error {
  override name = "InsecureFileError";
}

function assertPrivate(path: string, uid: number, mode: number): void {
  if (typeof process.getuid === "function" && uid !== process.getuid()) throw new InsecureFileError(`${path} belongs to another user.`);
  if ((mode & 0o077) !== 0) throw new InsecureFileError(`${path} is accessible by other users; run: chmod go-rwx ${path}`);
}

export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory()) throw new InsecureFileError(`${dir} is not a directory.`);
  assertPrivate(dir, stat.uid, stat.mode);
}

/** The file's text, or undefined when it does not exist. */
export function readPrivateFile(path: string): string | undefined {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    return undefined;
  }
  if (!stat.isFile()) throw new InsecureFileError(`${path} is not a regular file.`);
  assertPrivate(path, stat.uid, stat.mode);
  return readFileSync(path, "utf8");
}

export function writePrivateFile(path: string, text: string): void {
  ensurePrivateDir(dirname(path));
  const temporary = join(dirname(path), `.${randomBytes(6).toString("hex")}.tmp`);
  const fd = openSync(temporary, "wx", 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, path);
}

export function removePrivateFile(path: string): void {
  rmSync(path, { force: true });
}

/** A JSON file checked against its schema; a file that does not match is an error, not an empty state. */
export function readJsonFile<S extends z.ZodType>(path: string, schema: S): z.infer<S> | undefined {
  const text = readPrivateFile(path);
  if (text === undefined) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new InsecureFileError(`${path} is not valid JSON.`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new InsecureFileError(`${path} has an unexpected shape.`);
  return parsed.data;
}

export function writeJsonFile(path: string, value: unknown): void {
  writePrivateFile(path, `${JSON.stringify(value, null, 2)}\n`);
}
