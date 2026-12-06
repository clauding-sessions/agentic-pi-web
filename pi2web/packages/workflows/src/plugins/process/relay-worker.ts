// The relay between a main thread and the pipe to the other process (T9.5/3).
// It owns the pipe, so frames keep arriving while its main thread waits in a
// synchronous call: each frame is posted on the main thread's port and the
// shared counter is raised, which wakes an `Atomics.wait` (rpc-endpoint.ts).
// On the server side it starts the plugin process with the pipe as fd 3; in
// the plugin process it opens fd 3. Neither side reads the frames.
import { spawn, type ChildProcess } from "node:child_process";
import { Socket } from "node:net";
import { parentPort, workerData, type MessagePort } from "node:worker_threads";
import { commandEnvironment } from "../../command-env.ts";
import { frame, FrameReader } from "./frames.ts";

export interface RelayData {
  mode: "server" | "plugin";
  /** The plugin process's entry (server side). */
  entry?: string;
  port: MessagePort;
  /** [0]: raised once per frame delivered on `port`. */
  counter: Int32Array;
}

/** What the relay posts besides frames. */
export type RelayEvent = { closed: true; code: number | null; signal: string | null; pid?: number } | { started: true; pid: number };

const data = workerData as RelayData;
const deliver = (value: Uint8Array | RelayEvent) => {
  data.port.postMessage(value);
  Atomics.add(data.counter, 0, 1);
  Atomics.notify(data.counter, 0);
};

let child: ChildProcess | undefined;
let pipe: Socket;
if (data.mode === "server") {
  if (!data.entry) throw new Error("the relay needs the plugin process's entry");
  // No exec flags: the server's (--test, --inspect) are not the plugin process's. The
  // environment is a workflow command's: without Pi2Web's settings and secrets (S13).
  child = spawn(process.execPath, [data.entry], { env: commandEnvironment(), stdio: ["ignore", "inherit", "inherit", "pipe"], windowsHide: true });
  const stream = child.stdio[3];
  if (!(stream instanceof Socket)) throw new Error("the plugin process has no pipe");
  pipe = stream;
  const pid = child.pid;
  if (pid !== undefined) deliver({ started: true, pid });
  child.on("exit", (code, signal) => deliver({ closed: true, code, signal, ...(pid !== undefined ? { pid } : {}) }));
  child.on("error", () => deliver({ closed: true, code: null, signal: null }));
} else {
  pipe = new Socket({ fd: 3, readable: true, writable: true });
  // The server is gone: the plugin process ends, even when its main thread is stuck in a loop.
  pipe.on("close", () => process.kill(process.pid, "SIGKILL"));
}

const reader = new FrameReader();
pipe.on("data", (chunk: Buffer) => {
  let frames: Uint8Array[];
  try {
    frames = reader.push(chunk);
  } catch {
    pipe.destroy();
    child?.kill("SIGKILL");
    return;
  }
  for (const bytes of frames) deliver(bytes);
});
pipe.on("error", () => undefined);

parentPort?.on("message", (message: Uint8Array) => {
  if (!pipe.destroyed) pipe.write(frame(message));
});
