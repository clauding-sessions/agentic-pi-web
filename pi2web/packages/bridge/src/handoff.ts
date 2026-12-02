// How the extension learns where the server listens and its process's secret.
// The server writes both into a file only its user can read and names the
// file in P2W_BRIDGE. The extension reads the file once, deletes it and
// removes the variable, before any tool runs: the commands pi starts do not
// inherit the name, and the secret never was in pi's environment or argv
// (both readable through /proc or ps).
import { closeSync, constants, fstatSync, openSync, readSync, unlinkSync } from "node:fs";
import { isAbsolute } from "node:path";
import { BRIDGE_ENV, BRIDGE_PROTOCOL } from "./wire.ts";

export interface Credentials {
  readonly socket: string;
  readonly token: string;
}

const MAX_BYTES = 4096;
// pi loads extensions again on /reload and session replacement, in the same
// process; by then the file is gone, so the first load keeps what it read.
const KEPT = Symbol.for("pi2web.bridge.credentials");

export function takeCredentials(env: NodeJS.ProcessEnv = process.env): Credentials | undefined {
  const store = globalThis as { [KEPT]?: Credentials };
  const kept = store[KEPT];
  const path = env[BRIDGE_ENV];
  Reflect.deleteProperty(env, BRIDGE_ENV);
  if (kept) return kept;
  if (!path || !isAbsolute(path)) return undefined;
  const credentials = readHandoff(path);
  if (credentials) store[KEPT] = credentials;
  return credentials;
}

function readHandoff(path: string): Credentials | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) return undefined;
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    const length = readSync(fd, buffer, 0, buffer.length, 0);
    return parse(buffer.subarray(0, length).toString("utf8"));
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
    try {
      unlinkSync(path);
    } catch {
      // The server deletes it too, when pi ends.
    }
  }
}

function parse(text: string): Credentials | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { v, socket, token } = value as Record<string, unknown>;
  if (v !== BRIDGE_PROTOCOL || typeof socket !== "string" || !isAbsolute(socket) || typeof token !== "string" || !/^[\w-]{32,128}$/.test(token)) return undefined;
  return Object.freeze({ socket, token });
}
