// Local control of a running service (`pi2web-runner status`, `pause`,
// `resume`, `unpair`, and `settings` after a local change of the settings): a Unix socket in the runner's private folder (0700),
// so only the runner's user reaches it (threat model R18). No TCP port. The
// socket also keeps a second runner off the same folder.
import { chmodSync, unlinkSync } from "node:fs";
import { createConnection, createServer, type Server } from "node:net";
import { join } from "node:path";
import { z } from "zod";

export const LOCAL_COMMANDS = ["status", "pause", "resume", "unpair", "settings"] as const;
export type LocalCommand = (typeof LOCAL_COMMANDS)[number];

const Request = z.strictObject({ cmd: z.enum(LOCAL_COMMANDS) });

export const socketPath = (dir: string) => join(dir, "runner.sock");
/** sun_path holds 104 bytes on macOS, 108 on Linux. */
const MAX_SOCKET_PATH = 100;

export class LocalControlError extends Error {
  override name = "LocalControlError";
}

export type LocalHandler = (cmd: LocalCommand) => Promise<unknown> | unknown;

export class LocalControl {
  private readonly path: string;
  private server: Server | undefined;

  constructor(dir: string) {
    this.path = socketPath(dir);
    if (Buffer.byteLength(this.path) > MAX_SOCKET_PATH) throw new LocalControlError(`${this.path} is too long for a socket; set P2W_RUNNER_DIR to a shorter folder.`);
  }

  async listen(handler: LocalHandler): Promise<void> {
    if ((await askRunner(this.path, "status", 2_000, true)) !== undefined) throw new LocalControlError("A runner is running already for this folder.");
    try {
      unlinkSync(this.path);
    } catch {
      // no stale socket
    }
    const server = createServer((socket) => {
      let text = "";
      socket.setTimeout(5_000, () => socket.destroy());
      socket.on("error", () => undefined);
      socket.on("data", (chunk: Buffer) => {
        text += chunk.toString("utf8");
        if (text.length > 1024) return void socket.destroy();
        const end = text.indexOf("\n");
        if (end === -1) return;
        let parsed: z.ZodSafeParseResult<z.infer<typeof Request>>;
        try {
          parsed = Request.safeParse(JSON.parse(text.slice(0, end)));
        } catch {
          return void socket.end(`${JSON.stringify({ ok: false, error: "Not JSON." })}\n`);
        }
        if (!parsed.success) return void socket.end(`${JSON.stringify({ ok: false, error: "Unknown command." })}\n`);
        void Promise.resolve()
          .then(() => handler(parsed.data.cmd))
          .then(
            (result) => socket.end(`${JSON.stringify({ ok: true, result })}\n`),
            (error: unknown) => socket.end(`${JSON.stringify({ ok: false, error: error instanceof Error ? error.message.slice(0, 300) : "Failed." })}\n`),
          );
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.path, () => resolve());
    });
    chmodSync(this.path, 0o600);
    this.server = server;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      unlinkSync(this.path);
    } catch {
      // gone
    }
  }
}

/**
 * Sends a command to the running service. Undefined when none runs (no
 * socket, or nobody listening); throws with the service's message on a failure.
 */
export function askRunner(pathOrDir: string, cmd: LocalCommand, timeoutMs = 30_000, isPath = false): Promise<unknown> {
  const path = isPath ? pathOrDir : socketPath(pathOrDir);
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    let text = "";
    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      reject(new LocalControlError("The runner did not answer in time."));
    });
    socket.on("connect", () => socket.write(`${JSON.stringify({ cmd })}\n`));
    socket.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
    socket.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") resolve(undefined);
      else reject(new LocalControlError("The runner cannot be reached."));
    });
    socket.on("end", () => {
      try {
        const answer = JSON.parse(text) as { ok: boolean; result?: unknown; error?: string };
        if (answer.ok) resolve(answer.result ?? null);
        else reject(new LocalControlError(answer.error ?? "Failed."));
      } catch {
        reject(new LocalControlError("The runner sent an unreadable answer."));
      }
    });
  });
}
