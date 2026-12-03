// Short `pi` runs outside any session: a side job in JSON mode (`--mode json
// -p --no-session …`, e.g. a session's title) and the HTML export
// (`pi --export <file> <output>`). Input goes through stdin, never the command
// line (other local users can read a process's arguments). Never agent work.
import { spawn, type ChildProcess } from "node:child_process";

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

export interface PiCliOptions extends PiOnceOptions {
  /** Written to stdin; nothing is read from it otherwise. */
  input?: string;
  /** Variables set for this run on top of pi's environment (e.g. another agent dir). */
  env?: Record<string, string>;
}

export interface PiCliResult {
  /** pi's exit code; never a failure of its own, the caller decides. */
  code: number;
  stdout: string;
  /** pi's error output, at most 16 KiB: for the caller to pick a reason from, never to pass on whole. */
  stderr: string;
}

/** One pi CLI command (`pi update --models`, `pi auth print-api-key …`). */
export type RunPiCli = (args: readonly string[], options: PiCliOptions) => Promise<PiCliResult>;

/** Writes the session file's HTML export to `outputPath`; both absolute. */
export type ExportPiHtml = (sessionFile: string, outputPath: string, options: PiOnceOptions) => Promise<void>;

export class PiOnceError extends Error {
  override name = "PiOnceError";
}

/** Runs pi to its end; resolves with stdout, rejects with a short reason. */
function runPi(piPath: string, env: NodeJS.ProcessEnv, args: readonly string[], input: string | undefined, options: PiOnceOptions, anyExit = false): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  const max = options.maxOutputBytes ?? 4 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const child = spawn(piPath, args, {
      cwd: options.cwd,
      env,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", anyExit ? "pipe" : "ignore"],
      detached: true,
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 16 * 1024) stderr = (stderr + chunk.toString("utf8")).slice(0, 16 * 1024);
    });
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
      if (code !== 0 && !anyExit) return reject(new PiOnceError(`pi exited with code ${code}`));
      resolve({ code: code ?? 1, stdout: Buffer.concat(chunks), stderr });
    });
    if (child.stdin) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(input);
    }
  });
}

export async function runPiOnce(piPath: string, env: NodeJS.ProcessEnv, args: readonly string[], input: string, options: PiOnceOptions): Promise<PiOnceResult> {
  const { stdout } = await runPi(piPath, env, ["--mode", "json", "-p", ...args], input, options);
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

/** A pi CLI command to its end, whatever it exits with. */
export async function runPiCli(piPath: string, env: NodeJS.ProcessEnv, args: readonly string[], options: PiCliOptions): Promise<PiCliResult> {
  const { code, stdout, stderr } = await runPi(piPath, { ...env, ...options.env }, args, options.input, { maxOutputBytes: 1024 * 1024, ...options }, true);
  return { code, stdout: stdout.toString("utf8"), stderr };
}

const cliChildren = new Set<ChildProcess>();

/** A long-running pi CLI command in its own process group, stdin closed, stopped at shutdown unless it exited. */
export function spawnPiCli(piPath: string | undefined, env: NodeJS.ProcessEnv, args: readonly string[], cwd: string): ChildProcess {
  if (!piPath) throw new PiOnceError("pi is not available");
  const child = spawn(piPath, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  cliChildren.add(child);
  child.on("close", () => cliChildren.delete(child));
  return child;
}

/** Stops every running CLI command's process group (at shutdown). */
export function stopPiCliChildren(): void {
  for (const child of cliChildren) {
    try {
      if (child.pid) process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  }
}

const shellWord = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/**
 * How `script` runs pi in a pseudo-terminal, for the commands that refuse to
 * run without one (`pi auth login`). util-linux runs its `-c` through a
 * shell, so every word is quoted; BSD script (macOS) takes the words as they are.
 */
export function terminalCommand(piPath: string, args: readonly string[], platform: NodeJS.Platform = process.platform): { command: string; args: string[] } {
  if (platform === "darwin") return { command: "script", args: ["-q", "/dev/null", piPath, ...args] };
  return { command: "script", args: ["-q", "-e", "-c", ["exec", piPath, ...args].map(shellWord).join(" "), "/dev/null"] };
}

/** A pi CLI command in a pseudo-terminal: stdin and the terminal's output (stdout and stderr merged) as pipes; own process group, stopped at shutdown. */
export function spawnPiTerminal(piPath: string | undefined, env: NodeJS.ProcessEnv, args: readonly string[], cwd: string): ChildProcess {
  if (!piPath) throw new PiOnceError("pi is not available");
  const { command, args: scriptArgs } = terminalCommand(piPath, args);
  // A dumb terminal: no colours, no cursor movement around questions.
  const child = spawn(command, scriptArgs, { cwd, env: { ...env, SHELL: "/bin/sh", TERM: "dumb", NO_COLOR: "1", FORCE_COLOR: "0" }, stdio: ["pipe", "pipe", "pipe"], detached: true });
  cliChildren.add(child);
  child.on("close", () => cliChildren.delete(child));
  return child;
}
