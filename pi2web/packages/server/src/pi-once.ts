// Short `pi` runs outside any session: a side job in JSON mode (`--mode json
// -p --no-session …`, e.g. a session's title), the HTML export
// (`pi --export <file> <output>`) and saving a project trust decision. Input goes through stdin, never the command
// line (other local users can read a process's arguments). Never agent work.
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

/** Writes the session file's HTML export to `outputPath`; both absolute. */
export type ExportPiHtml = (sessionFile: string, outputPath: string, options: PiOnceOptions) => Promise<void>;

export class PiOnceError extends Error {
  override name = "PiOnceError";
}

/** Runs pi to its end; resolves with stdout, rejects with a short reason. */
function runPi(piPath: string, env: NodeJS.ProcessEnv, args: readonly string[], input: string | undefined, options: PiOnceOptions): Promise<Buffer> {
  const max = options.maxOutputBytes ?? 4 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const child = spawn(piPath, args, {
      cwd: options.cwd,
      env,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
      detached: true,
    });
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
    child.stdout?.on("data", (chunk: Buffer) => {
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
      resolve(Buffer.concat(chunks));
    });
    if (child.stdin) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(input);
    }
  });
}

export async function runPiOnce(piPath: string, env: NodeJS.ProcessEnv, args: readonly string[], input: string, options: PiOnceOptions): Promise<PiOnceResult> {
  const stdout = await runPi(piPath, env, ["--mode", "json", "-p", ...args], input, options);
  const events: Record<string, unknown>[] = [];
  for (const line of stdout.toString("utf8").split("\n")) {
    try {
      const value: unknown = JSON.parse(line);
      if (typeof value === "object" && value !== null && !Array.isArray(value)) events.push(value as Record<string, unknown>);
    } catch {
      // Not an event.
    }
  }
  return { events };
}

/**
 * pi's own exporter, the one its `/export` uses for a file: it reads the
 * session file and writes one HTML file. It starts no session, extension or
 * model. Both paths are absolute, so neither reads as an option.
 */
export async function exportPiHtml(piPath: string, env: NodeJS.ProcessEnv, sessionFile: string, outputPath: string, options: PiOnceOptions): Promise<void> {
  if (!sessionFile.startsWith("/") || !outputPath.startsWith("/")) throw new PiOnceError("Export paths must be absolute");
  await runPi(piPath, env, ["--export", sessionFile, outputPath], undefined, { maxOutputBytes: 64 * 1024, ...options });
}

const TRUST_EXTENSION = new URL("./trust-extension.ts", import.meta.url).pathname;

/**
 * Saves "trust this folder" through pi's own mechanism: pi starts in `cwd`
 * with nothing but `trust-extension.ts`, which answers its `project_trust`
 * event with "yes, remember", so pi writes trust.json under its own lock.
 * Nothing of the project loads (no extensions, skills, MCP, tools, context
 * files, no network), no session is written, and with stdin closed pi
 * stops right after startup. pi asks only when the folder holds resources
 * that need trust; the caller checks that first and reads the result back.
 */
export async function trustPiProject(piPath: string, env: NodeJS.ProcessEnv, cwd: string, options: Omit<PiOnceOptions, "cwd">): Promise<void> {
  if (!cwd.startsWith("/")) throw new PiOnceError("The folder must be absolute");
  const args = [
    "--mode", "rpc", "--no-session", "--offline", "--no-extensions", "--no-skills", "--no-mcp", "--no-tools",
    "--no-prompt-templates", "--no-themes", "--no-context-files", "-e", TRUST_EXTENSION,
  ];
  await runPi(piPath, env, args, "", { maxOutputBytes: 1024 * 1024, ...options, cwd });
}
