// The errors a session process start or command answers with: short, meant
// for the user, never pi's raw stderr (S11).
import { DIALOG_METHODS, getState, type UiRequest } from "@pi2web/pi-rpc";
import type { SessionProcess } from "./session-process.ts";

export class ProcessError extends Error {
  override name = "ProcessError";
  readonly status: 400 | 409 | 500 | 503;
  constructor(message: string, status: 400 | 409 | 500 | 503 = 503) {
    super(message);
    this.status = status;
  }
}

/**
 * The message pi printed for the user when it would not start (an extension
 * that fails to load ends pi in RPC mode): its `Error:` line and the `Hint:`
 * after it, without terminal colors. Undefined when it printed none.
 */
export function piStartError(stderr: string): string | undefined {
  // eslint-disable-next-line no-control-regex
  const lines = stderr.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").split("\n").map((line) => line.trim());
  const at = lines.findIndex((line) => line.startsWith("Error:"));
  if (at === -1) return undefined;
  const message = [lines[at], lines[at + 1]?.startsWith("Hint:") ? lines[at + 1] : undefined].filter(Boolean).join(" ");
  return message.length > 500 ? `${message.slice(0, 499)}…` : message;
}

export function startupDialogError(request: UiRequest): ProcessError {
  const title = typeof request.title === "string" ? request.title.replace(/\s+/g, " ").trim().slice(0, 120) : "";
  return new ProcessError(
    `An extension asks a question while the session starts${title ? ` ("${title}")` : ""}, ` +
      "and pi cannot take an answer that early in RPC mode. Run pi in a terminal in this folder to answer it there, or turn the extension off.",
    500,
  );
}

/** Resolves at pi's first get_state. A session_start dialog can never be answered (pi 1.7; docs/proposals/rpc-session-start-dialogs.md): fail at once; one with a timeout is waited for. */
export async function waitStarted(proc: SessionProcess, timeoutMs: number): Promise<void> {
  const { client } = proc;
  let offDialog = () => {};
  try {
    await Promise.race([
      getState(client, { timeoutMs }).then((state) => {
        // A remote session's file is a path on its PC, never one to open here.
        if (!proc.remote) proc.sessionFile = state.sessionFile;
        proc.running ||= state.isStreaming;
        proc.compacting ||= state.isCompacting;
      }),
      new Promise<never>((_, reject) => {
        offDialog = client.onUiRequest((request) => {
          if (DIALOG_METHODS.has(request.method) && typeof request.timeout !== "number") reject(startupDialogError(request));
        });
      }),
    ]);
  } finally {
    offDialog();
  }
}
