// One short `pi` run outside any session (`--mode json -p --no-session …`):
// the input goes through stdin, never the command line (other local users can
// read a process's arguments), and the answer is pi's JSONL event stream. Used
// for small side jobs such as a session's title; never for agent work.
import { spawn } from "node:child_process";

export interface PiOnceOptions {
  cwd: string;
  timeoutMs: number;
  /** Most bytes of stdout kept; a run that writes more is stopped. */
  maxOutputBytes?: number;
}

export interface PiOnceResult {
  /** pi's JSON events, in order; lines that are not JSON objects are left out. */
  events: Record<string, unknown>[];
}

export type RunPiOnce = (args: readonly string[], input: string, options: PiOnceOptions) => Promise<PiOnceResult>;

export class PiOnceError extends Error {
  override name = "PiOnceError";
}

export function runPiOnce(piPath: string, env: NodeJS.ProcessEnv, args: readonly string[], input: string, options: PiOnceOptions): Promise<PiOnceResult> {
  const max = options.maxOutputBytes ?? 4 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const child = spawn(piPath, ["--mode", "json", "-p", ...args], { cwd: options.cwd, env, stdio: ["pipe", "pipe", "ignore"], detached: true });
    const chunks: Buffer[] = [];
    let size = 0;
    let failure: string | undefined;
    const stop = (reason: string) => {
      failure ??= reason;
      try {
        // The whole group: an extension may have started children of its own.
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const timer = setTimeout(() => stop("pi did not answer in time"), options.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) return stop("pi's answer was too long");
      chunks.push(chunk);
    });
    child.on("error", () => {
      clearTimeout(timer);
      reject(new PiOnceError("pi could not be started"));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (failure) return reject(new PiOnceError(failure));
      if (code !== 0) return reject(new PiOnceError(`pi exited with code ${code}`));
      const events: Record<string, unknown>[] = [];
      for (const line of Buffer.concat(chunks).toString("utf8").split("\n")) {
        try {
          const value: unknown = JSON.parse(line);
          if (typeof value === "object" && value !== null && !Array.isArray(value)) events.push(value as Record<string, unknown>);
        } catch {
          // Not an event.
        }
      }
      resolve({ events });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
  });
}
