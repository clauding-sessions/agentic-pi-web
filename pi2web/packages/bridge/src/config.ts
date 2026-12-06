// Where the server listens and the key that proves this pi is the one it
// started. The key comes in a file the server wrote for this process alone:
// read once, then deleted, and both variables removed from the environment,
// so nothing pi runs later (bash, tools, a nested pi) can find it. The
// environment itself would not do: a process's initial environment stays
// readable to the same user (/proc/<pid>/environ, `ps eww`).
import { closeSync, constants, fstatSync, openSync, readSync, unlinkSync } from "node:fs";
import { ENV_KEY_FILE, ENV_MCP_SERVERS, ENV_SANDBOX, ENV_SOCKET, KEY_PATTERN } from "./protocol.ts";

export interface BridgeConfig {
  socket: string;
  key: string;
  /** The host requires the sandbox (ENV_SANDBOX): no session of this pi runs without it. */
  sandboxRequired?: true;
  /** The MCP servers this pi may connect (ENV_MCP_SERVERS); missing: pi's own MCP decides. */
  mcpServers?: string[];
}

const MCP_SERVER = /^[\w.-]{1,64}$/;

/** The server names of ENV_MCP_SERVERS; a value that does not read is no server at all, never every one. */
export function parseMcpServers(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  try {
    const list: unknown = JSON.parse(value);
    return Array.isArray(list) ? [...new Set(list.filter((name): name is string => typeof name === "string" && MCP_SERVER.test(name)))] : [];
  } catch {
    return [];
  }
}

// pi creates a new extension instance on /reload and when it replaces the
// session; the key file is gone by then, so the first read is kept here.
const STASH = Symbol.for("pi2web.bridge.config");
type Stash = { [STASH]?: BridgeConfig | null };

export function takeBridgeConfig(env: NodeJS.ProcessEnv = process.env): BridgeConfig | undefined {
  const holder = globalThis as Stash;
  if (holder[STASH] !== undefined) return holder[STASH] ?? undefined;
  const socket = env[ENV_SOCKET];
  const file = env[ENV_KEY_FILE];
  const required = env[ENV_SANDBOX] === "required";
  const mcpServers = parseMcpServers(env[ENV_MCP_SERVERS]);
  for (const name of [ENV_SOCKET, ENV_KEY_FILE, ENV_SANDBOX, ENV_MCP_SERVERS]) Reflect.deleteProperty(env, name);
  const key = file ? readKeyOnce(file) : undefined;
  const config = socket && key ? { socket, key, ...(required ? { sandboxRequired: true as const } : {}), ...(mcpServers ? { mcpServers } : {}) } : null;
  Object.defineProperty(holder, STASH, { value: config, enumerable: false, writable: false, configurable: false });
  return config ?? undefined;
}

/** The key file's content, if it is a small regular file holding a key; deleted in any case. */
export function readKeyOnce(file: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 128) return undefined;
    const buffer = Buffer.alloc(128);
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    const key = buffer.subarray(0, read).toString("utf8").trim();
    return KEY_PATTERN.test(key) ? key : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
    try {
      unlinkSync(file);
    } catch {
      // gone already
    }
  }
}
