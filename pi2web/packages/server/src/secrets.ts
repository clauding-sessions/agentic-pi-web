// Pi2Web's own secrets live in files only the user can read. The server key
// signs login cookies; the access token is the default credential. Neither is
// derived from the password, and neither is ever passed to pi (S6, S9).
import { randomBytes } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";

export interface Secrets {
  /** 32 random bytes; HMAC key for session cookies. */
  serverKey: Buffer;
  /** URL-safe random token, the credential when no password is set. */
  accessToken: string;
}

const KEY_FILE = "server.key";
const TOKEN_FILE = "access-token";

export class InsecureStateError extends Error {
  override name = "InsecureStateError";
}

export function loadSecrets(stateDir: string): Secrets {
  ensurePrivateDir(stateDir);
  const key = readOrCreate(join(stateDir, KEY_FILE), () => randomBytes(32).toString("hex"));
  const token = readOrCreate(join(stateDir, TOKEN_FILE), () => randomBytes(32).toString("base64url"));
  if (!/^[0-9a-f]{64}$/.test(key)) throw new InsecureStateError(`${KEY_FILE} is malformed; delete it to create a new one.`);
  if (!/^[\w-]{32,}$/.test(token)) throw new InsecureStateError(`${TOKEN_FILE} is malformed; delete it to create a new one.`);
  return { serverKey: Buffer.from(key, "hex"), accessToken: token };
}

/** New key and token: every login cookie and the old token stop working. */
export function rotateSecrets(stateDir: string): Secrets {
  ensurePrivateDir(stateDir);
  for (const file of [KEY_FILE, TOKEN_FILE]) rmSync(join(stateDir, file), { force: true });
  return loadSecrets(stateDir);
}

function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory()) throw new InsecureStateError(`${dir} is not a directory.`);
  assertPrivate(dir, stat.uid, stat.mode);
}

function readOrCreate(path: string, create: () => string): string {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    // O_EXCL: never follow or overwrite something another user put there.
    const fd = openSync(path, "wx", 0o600);
    try {
      const value = create();
      writeSync(fd, `${value}\n`);
      return value;
    } finally {
      closeSync(fd);
    }
  }
  if (!stat.isFile()) throw new InsecureStateError(`${path} is not a regular file.`);
  assertPrivate(path, stat.uid, stat.mode);
  return readFileSync(path, "utf8").trim();
}

function assertPrivate(path: string, uid: number, mode: number): void {
  if (typeof process.getuid === "function" && uid !== process.getuid()) {
    throw new InsecureStateError(`${path} belongs to another user.`);
  }
  if ((mode & 0o077) !== 0) {
    throw new InsecureStateError(`${path} is accessible by other users; run: chmod go-rwx ${path}`);
  }
}
