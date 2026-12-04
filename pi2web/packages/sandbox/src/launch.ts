// Finding the sandbox program, checking that it works here, and turning one
// command into the line pi's shell runs. pi's own shell backend starts the
// line, so its output streaming, timeout and process-tree kill stay pi's.
import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { sandboxEnv } from "./env.ts";
import { bwrapArgv } from "./linux.ts";
import { sandboxExecArgv } from "./macos.ts";
import type { SandboxPolicy } from "./policy.ts";

export interface Launcher {
  platform: "linux" | "darwin";
  /** bwrap's absolute path; sandbox-exec's is fixed. */
  program: string;
}

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** The sandbox program, from absolute PATH entries only; undefined when there is none. */
export function findLauncher(platform: NodeJS.Platform, path: string | undefined): Launcher | undefined {
  if (platform === "darwin") return isExecutable(SANDBOX_EXEC) ? { platform, program: SANDBOX_EXEC } : undefined;
  if (platform !== "linux") return undefined;
  for (const dir of [...(path ?? "").split(delimiter), "/usr/bin", "/bin"]) {
    if (!dir || !isAbsolute(dir)) continue;
    const candidate = join(dir, "bwrap");
    if (isExecutable(candidate)) return { platform, program: candidate };
  }
  return undefined;
}

/** The full argument vector that runs `command` sandboxed. `tmpDir` is the private temp folder on macOS. */
export function sandboxArgv(launcher: Launcher, policy: SandboxPolicy, hostEnv: Readonly<Record<string, string | undefined>>, command: string, tmpDir: string): string[] {
  const env = sandboxEnv(hostEnv, { network: policy.network, tmpDir: launcher.platform === "linux" ? "/tmp" : tmpDir, shell: policy.shell });
  return launcher.platform === "linux" ? bwrapArgv(launcher.program, policy, env, command) : sandboxExecArgv(policy, env, tmpDir, command);
}

/** A POSIX shell word for any string. */
export const shellQuote = (word: string): string => `'${word.replace(/'/g, "'\\''")}'`;

/** The line pi's shell runs instead of the command: it becomes the sandbox (`exec`). */
export const shellLine = (argv: readonly string[]): string => `exec ${argv.map(shellQuote).join(" ")}`;

export type ProbeResult = { ok: true } | { ok: false; reason: string };

/** Runs `true` in the sandbox the policy describes: user namespaces may be off, a profile may not load. */
export function probe(launcher: Launcher, policy: SandboxPolicy, tmpDir: string): Promise<ProbeResult> {
  const [program, ...args] = sandboxArgv(launcher, policy, { PATH: "/usr/bin:/bin" }, "true", tmpDir);
  return new Promise((resolve) => {
    execFile(program ?? "", args, { timeout: 10_000, maxBuffer: 64 * 1024 }, (error, _stdout, stderr) => {
      if (!error) return resolve({ ok: true });
      const line = String(stderr).trim().split("\n")[0]?.slice(0, 200);
      resolve({ ok: false, reason: line ? `The sandbox does not start here: ${line}` : "The sandbox does not start here." });
    });
  });
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
