// Server configuration from the environment, validated once at startup.
// Anything unsafe fails here, before a socket is opened (fail closed).
import { isIP } from "node:net";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { isFrameAncestorSource } from "./headers.ts";

export interface Config {
  host: string;
  port: number;
  /** "token" or "password": the one credential that unlocks the UI; "none" only on loopback. */
  auth: "token" | "password" | "none";
  password: string | undefined;
  /** Extra hostnames (besides loopback names and IP literals) the Host header may name. */
  allowedHosts: string[];
  /** Origins besides our own that may frame the UI. */
  frameAncestors: string[];
  /** Pi2Web's own state: server key, access token. Created with mode 0700. */
  stateDir: string;
  /** Built SPA to serve; undefined serves a placeholder page. */
  webDir: string | undefined;
  /** Idle time before a session's pi process stops; 0 keeps it running. */
  idleTimeoutMs: number;
  /** Most pi session processes at once. */
  maxProcesses: number;
  /** Development helpers such as the bare chat page at /dev/chat. */
  devTools: boolean;
  /** The installed web app's name (PWA manifest `name` and `short_name`). */
  appName: string;
  /** The user's home directory (`HOME`). */
  home: string;
  /** pi's config directory, as pi resolves it (`PI_CODING_AGENT_DIR`, else ~/.pi/agent). */
  piAgentDir: string;
  /** `PI_CODING_AGENT_SESSION_DIR` when set; otherwise pi's settings decide. */
  piSessionDir: string | undefined;
  /** The public listener (webhooks, hosted forms and chats, resumes; W1); undefined when off. */
  publicListener: { host: string; port: number } | undefined;
  /**
   * Web push (S12): the VAPID subject push services may contact (`mailto:` or `https:`), and push
   * service hosts accepted besides the known ones (exact names, for a self-hosted service).
   */
  push: { subject: string; extraHosts: string[] };
}

export const DEFAULT_PORT = 31415;
/** The public listener's port when P2W_PUBLIC_PORT names none: the admin port's next one (T9.4/1). */
export const DEFAULT_PUBLIC_PORT = DEFAULT_PORT + 1;
export const DEFAULT_APP_NAME = "Pi2Web";
/** Pi2Web's own VAPID subject (Pi Web used its project page). */
export const DEFAULT_PUSH_SUBJECT = "https://www.npmjs.com/package/pi2web";
/** A network-reachable password must resist guessing beyond the throttle. */
export const MIN_NETWORK_PASSWORD_LENGTH = 12;

const list = (value: string | undefined) =>
  (value ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);

const EnvSchema = z.object({
  P2W_HOST: z.string().trim().min(1).default("127.0.0.1"),
  P2W_PORT: z.coerce.number().int().min(0).max(65_535).default(DEFAULT_PORT),
  P2W_PASSWORD: z.string().optional(),
  P2W_AUTH: z.enum(["token", "password", "none"]).optional(),
  P2W_ALLOWED_HOSTS: z.string().optional(),
  P2W_FRAME_ANCESTORS: z.string().optional(),
  P2W_STATE_DIR: z.string().optional(),
  P2W_WEB_DIR: z.string().optional(),
  P2W_IDLE_TIMEOUT_MS: z.coerce.number().int().min(0).max(2_147_483_647).default(10 * 60_000),
  P2W_MAX_PROCESSES: z.coerce.number().int().min(1).max(1_000).default(20),
  P2W_DEV: z.enum(["0", "1"]).default("0"),
  P2W_APP_NAME: z.string().max(100).optional(),
  P2W_PUBLIC_HOST: z.string().trim().min(1).optional(),
  // "off" turns the public listener off; 0 picks a free port (tests); left out, P2W_PORT + 1.
  P2W_PUBLIC_PORT: z.union([z.literal("off"), z.coerce.number().int().min(0).max(65_535)]).optional(),
  P2W_PUSH_SUBJECT: z.string().trim().max(500).optional(),
  P2W_PUSH_HOSTS: z.string().max(2000).optional(),
  // pi's own; read so Pi2Web finds pi's files where pi keeps them.
  PI_CODING_AGENT_DIR: z.string().optional(),
  PI_CODING_AGENT_SESSION_DIR: z.string().optional(),
});

export class ConfigError extends Error {
  override name = "ConfigError";
}

export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h === "::1") return true;
  return isIP(h) === 4 && h.startsWith("127.");
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path.join(".") ?? "environment";
    throw new ConfigError(`Invalid ${field}.`);
  }
  const e = parsed.data;
  const password = e.P2W_PASSWORD === "" ? undefined : e.P2W_PASSWORD;
  const auth = e.P2W_AUTH ?? (password ? "password" : "token");
  const loopback = isLoopbackHost(e.P2W_HOST);

  if (auth === "password" && !password) {
    throw new ConfigError("P2W_AUTH=password needs P2W_PASSWORD.");
  }
  if (auth !== "password" && password) {
    throw new ConfigError(`P2W_PASSWORD is set but P2W_AUTH=${auth}; remove one of them.`);
  }
  if (auth === "none" && !loopback) {
    throw new ConfigError(`Refusing to listen on ${e.P2W_HOST} without authentication.`);
  }
  if (auth === "password" && !loopback && (password?.length ?? 0) < MIN_NETWORK_PASSWORD_LENGTH) {
    throw new ConfigError(
      `P2W_PASSWORD must have at least ${MIN_NETWORK_PASSWORD_LENGTH} characters when listening on ${e.P2W_HOST}.`,
    );
  }
  for (const [name, value] of [["P2W_STATE_DIR", e.P2W_STATE_DIR], ["P2W_WEB_DIR", e.P2W_WEB_DIR]] as const) {
    if (value !== undefined && !isAbsolute(value)) throw new ConfigError(`${name} must be an absolute path.`);
  }

  const publicPort = e.P2W_PUBLIC_PORT ?? (e.P2W_PORT === 0 ? 0 : e.P2W_PORT + 1);
  if (publicPort !== "off" && publicPort > 65_535) throw new ConfigError("P2W_PORT is the last port: set P2W_PUBLIC_PORT for the public listener, or P2W_PUBLIC_PORT=off.");
  if (publicPort !== "off" && publicPort !== 0 && publicPort === e.P2W_PORT) {
    throw new ConfigError("P2W_PUBLIC_PORT must differ from P2W_PORT: the public listener never serves the admin UI.");
  }

  const pushSubject = e.P2W_PUSH_SUBJECT || DEFAULT_PUSH_SUBJECT;
  if (!isPushSubject(pushSubject)) throw new ConfigError("P2W_PUSH_SUBJECT must be a mailto: address or an https: URL.");
  const pushHosts = list(e.P2W_PUSH_HOSTS).map((host) => host.toLowerCase());
  const badHost = pushHosts.find((host) => !DNS_NAME.test(host));
  if (badHost !== undefined) throw new ConfigError(`P2W_PUSH_HOSTS: invalid host ${JSON.stringify(badHost)}.`);

  const home = env.HOME ?? homedir();
  const frameAncestors = list(e.P2W_FRAME_ANCESTORS);
  const badSource = frameAncestors.find((source) => !isFrameAncestorSource(source));
  if (badSource !== undefined) throw new ConfigError(`P2W_FRAME_ANCESTORS: invalid source ${JSON.stringify(badSource)}.`);

  return {
    host: e.P2W_HOST,
    port: e.P2W_PORT,
    auth,
    password,
    allowedHosts: list(e.P2W_ALLOWED_HOSTS),
    frameAncestors,
    stateDir: e.P2W_STATE_DIR ?? join(home, ".pi", "pi2web"),
    webDir: e.P2W_WEB_DIR,
    idleTimeoutMs: e.P2W_IDLE_TIMEOUT_MS,
    maxProcesses: e.P2W_MAX_PROCESSES,
    devTools: e.P2W_DEV === "1",
    appName: e.P2W_APP_NAME?.trim() || DEFAULT_APP_NAME,
    home,
    piAgentDir: expandHome(e.PI_CODING_AGENT_DIR || join("~", ".pi", "agent"), home),
    piSessionDir: e.PI_CODING_AGENT_SESSION_DIR ? expandHome(e.PI_CODING_AGENT_SESSION_DIR, home) : undefined,
    publicListener: publicPort === "off" ? undefined : { host: e.P2W_PUBLIC_HOST ?? "127.0.0.1", port: publicPort },
    push: { subject: pushSubject, extraHosts: pushHosts },
  };
}

/** A DNS name with at least two labels; no IP literal, port or wildcard. */
const DNS_NAME = /^(?=.{1,253}$)(?!\d+(?:\.\d+)*$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** What push services accept as a VAPID subject (RFC 8292 §2.1); Apple refuses anything that is not a valid URL. */
export function isPushSubject(value: string): boolean {
  if (/^mailto:[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.length > 0 && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** `~` and `~/…` as pi expands them; other relative paths resolve from the server's folder, as in pi. */
export function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  if (path.startsWith("~/")) return join(home, path.slice(2));
  return resolve(path);
}
