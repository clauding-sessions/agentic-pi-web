// One run of the Code node's code in a child process (JavaScript and Python
// alike, T11.1/3): the task as one JSON line on stdin, the result as a
// `__PI_RESULT__` line on stdout; everything else on stdout and stderr is the
// console. A timeout, a cancel or too much output kills the process (with the
// sandbox, its whole namespace).
import { spawn } from "node:child_process";
import { WorkflowError } from "../errors.ts";
import { codeLaunch, type CodeLaunchOptions } from "./code-sandbox.ts";

export const RESULT_PREFIX = "__PI_RESULT__";
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

export interface CodeRun {
  result: unknown;
  console: string[];
  /** Why the code ran without the sandbox. */
  unsandboxed?: string;
}

export interface ChildRunOptions extends CodeLaunchOptions {
  input: unknown;
  timeoutMs: number;
  signal: AbortSignal;
  /** The error for a process that ended without a result after a kill or an out-of-memory. */
  stopped(code: number | null, signal: NodeJS.Signals | null, stderr: string): WorkflowError;
  /** The error when the program does not start. */
  unavailable: string;
}

export async function runInChild(options: ChildRunOptions): Promise<CodeRun> {
  if (options.signal.aborted) throw new WorkflowError("canceled", "The execution was canceled");
  const launch = await codeLaunch(options);
  const [program, ...args] = launch.argv;
  return new Promise<CodeRun>((resolve, reject) => {
    const child = spawn(program ?? "", args, { cwd: launch.cwd, env: launch.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    let size = 0;
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal.removeEventListener("abort", onAbort);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      launch.cleanup();
      action();
    };
    const onAbort = () => finish(() => reject(new WorkflowError("canceled", "The execution was canceled")));
    const timer = setTimeout(() => finish(() => reject(new WorkflowError("code_timeout", `The code ran longer than ${options.timeoutMs} ms`))), options.timeoutMs);
    options.signal.addEventListener("abort", onAbort, { once: true });
    const collect = (chunk: Buffer, into: "out" | "err") => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) {
        finish(() => reject(new WorkflowError("code_invalid_return", "The code's output is larger than 32 MB")));
        return;
      }
      if (into === "out") stdout += chunk.toString("utf8");
      else stderr += chunk.toString("utf8");
    };
    child.stdout.on("data", (chunk: Buffer) => collect(chunk, "out"));
    child.stderr.on("data", (chunk: Buffer) => collect(chunk, "err"));
    child.stdin.on("error", () => {});
    child.on("error", (error) => finish(() => reject(new WorkflowError("code_unavailable", `${options.unavailable}: ${error.message}`))));
    child.on("close", (code, killedBy) => {
      const line = stdout.split("\n").find((entry) => entry.startsWith(RESULT_PREFIX));
      const extra = [...stdout.split("\n").filter((entry) => entry && !entry.startsWith(RESULT_PREFIX)), ...stderr.split("\n").filter(Boolean)].slice(0, 50);
      if (!line) {
        finish(() => reject(options.stopped(code, killedBy, stderr)));
        return;
      }
      let payload: { result?: unknown; error?: { code: string; message: string; description?: string }; console?: unknown };
      try {
        payload = JSON.parse(line.slice(RESULT_PREFIX.length)) as typeof payload;
      } catch {
        finish(() => reject(new WorkflowError("code_invalid_return", "The code's result could not be read")));
        return;
      }
      const console = [...(Array.isArray(payload.console) ? payload.console.map(String) : []), ...extra].slice(0, 200);
      if (payload.error) {
        const error = new WorkflowError(String(payload.error.code), String(payload.error.message), payload.error.description ? { description: payload.error.description } : {});
        Object.assign(error, { console });
        finish(() => reject(error));
      } else finish(() => resolve({ result: payload.result ?? null, console, ...(launch.unsandboxed ? { unsandboxed: launch.unsandboxed } : {}) }));
    });
    child.stdin.end(`${JSON.stringify(options.input)}\n`);
  });
}
