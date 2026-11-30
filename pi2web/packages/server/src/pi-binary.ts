// Finds the system pi and checks that it speaks the RPC protocol we test against.
import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

/** Oldest pi release Pi2Web is tested with. */
export const MIN_PI_VERSION = "1.7.0";

export const INSTALL_HINT =
  "Install pi (https://pi.dev, or `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`) or set P2W_PI_BIN.";

export type PiCheck =
  | { ok: true; path: string; version: string }
  | { ok: false; reason: "missing" | "unusable" | "too-old"; message: string; path?: string; version?: string };

/** `P2W_PI_BIN` (a path or a command name) or `pi`, searched on PATH. */
export function resolvePiPath(env: NodeJS.ProcessEnv): string | undefined {
  const wanted = env.P2W_PI_BIN?.trim() || "pi";
  if (wanted.includes("/")) return isExecutable(wanted) && isAbsolute(wanted) ? wanted : undefined;
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    // An empty or relative PATH entry means the current directory: never search it.
    if (!dir || !isAbsolute(dir)) continue;
    const candidate = join(dir, wanted);
    if (isExecutable(candidate)) return candidate;
  }
  return undefined;
}

export function parseVersion(output: string): string | undefined {
  return /(?:^|\s|v)(\d+\.\d+\.\d+)(?:[-+\s]|$)/m.exec(output)?.[1];
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}

export async function checkPi(env: NodeJS.ProcessEnv, minVersion = MIN_PI_VERSION): Promise<PiCheck> {
  const path = resolvePiPath(env);
  if (!path) {
    const where = env.P2W_PI_BIN ? `P2W_PI_BIN (${env.P2W_PI_BIN}) is not an executable absolute path.` : "pi was not found on PATH.";
    return { ok: false, reason: "missing", message: `${where} ${INSTALL_HINT}` };
  }
  const output = await run(path, ["--version"], env);
  const version = output === undefined ? undefined : parseVersion(output);
  if (!version) {
    return { ok: false, reason: "unusable", path, message: `${path} --version did not report a version.` };
  }
  if (compareVersions(version, minVersion) < 0) {
    return {
      ok: false,
      reason: "too-old",
      path,
      version,
      message: `pi ${version} is too old; Pi2Web needs ${minVersion} or newer. Run \`pi update\`.`,
    };
  }
  return { ok: true, path, version };
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function run(path: string, args: string[], env: NodeJS.ProcessEnv): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(path, args, { env, timeout: 15_000, maxBuffer: 64 * 1024 }, (error, stdout) => {
      resolve(error ? undefined : String(stdout));
    });
  });
}
