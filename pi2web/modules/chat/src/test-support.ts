// For the tests of the chat routes: the app with the fake pi or with the real
// system pi (and a mock model), and a page's event stream read in the background.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { RpcClient, type RpcClientOptions } from "@pi2web/pi-rpc";
import { FAKE_PI } from "@pi2web/pi-rpc/testing";
import { AuthThrottle, Authenticator, ProcessManager, createApp, loadConfig, resolvePiPath, type ServerContext } from "@pi2web/server";
import { chatModule } from "./index.ts";

export const piPath = resolvePiPath(process.env);
export const skipWithoutPi = piPath === undefined || spawnSync(piPath, ["--version"]).status !== 0 ? "pi not installed" : false;

export type Event = { type: string } & Record<string, unknown>;
export type Call = (path: string, body?: unknown, method?: string) => Response | Promise<Response>;

const log = { info() {}, warn() {}, error() {} };

/** The chat module on a server whose pi uses `agentDir`; every pi stops after the test. */
export function realPiApp(t: { after(fn: () => unknown): void }, home: string, agentDir: string): { call: Call; processes: ProcessManager } {
  const processes = new ProcessManager({
    piPath,
    env: { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
    idleTimeoutMs: 0,
    maxProcesses: 4,
    log,
  });
  t.after(() => processes.closeAll());
  return app(loadConfig({ HOME: home, PI_CODING_AGENT_DIR: agentDir, P2W_AUTH: "none" }), processes, piPath ?? "");
}

/** The chat module with the fake pi (`@pi2web/pi-rpc/testing`); `piPath` "" makes pi unavailable. */
export function fakePiApp(env: Record<string, string> = {}, path = "/usr/bin/pi"): { call: Call; processes: ProcessManager } {
  const processes = new ProcessManager({
    piPath: path,
    env: { PATH: process.env.PATH },
    idleTimeoutMs: 0,
    maxProcesses: 4,
    log,
    shutdownGraceMs: 500,
    createClient: (o: RpcClientOptions) => new RpcClient({ ...o, command: process.execPath, args: [FAKE_PI, ...o.args] }),
  });
  return app(loadConfig({ HOME: "/home/u", P2W_AUTH: "none", ...env }), processes, "/usr/bin/pi");
}

function app(config: ServerContext["config"], processes: ProcessManager, path: string): { call: Call; processes: ProcessManager } {
  const server = createApp(
    {
      config,
      auth: new Authenticator(undefined, randomBytes(32)),
      throttle: new AuthThrottle(),
      log,
      pi: { ok: true, path, version: "1.7.0" },
      processes,
      version: "test",
    },
    [chatModule],
  );
  const call: Call = (path, body, method) =>
    server.request(`http://127.0.0.1${path}`, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: { host: "127.0.0.1", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { call, processes };
}

/** A page's event stream, read in the background. */
export async function stream(call: Call, sessionId: string) {
  const res = await call(`/api/agent/${sessionId}/events`);
  const body = res.body;
  assert.ok(body, "the stream has a body");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const events: Event[] = [];
  let buffer = "";
  let wake = () => {};
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const data = /^data: (.*)$/m.exec(buffer.slice(0, end))?.[1];
        buffer = buffer.slice(end + 2);
        if (data) events.push(JSON.parse(data) as Event);
      }
      wake();
    }
  })();
  const until = async (ok: (events: Event[]) => boolean, ms = 20_000) => {
    const deadline = Date.now() + ms;
    while (!ok(events)) {
      if (Date.now() > deadline) assert.fail(`timed out; got ${events.map((e) => e.type).join(", ")}`);
      await new Promise<void>((resolve) => {
        wake = resolve;
        setTimeout(resolve, 100);
      });
    }
  };
  return { events, until, close: () => reader.cancel() };
}

export const has = (type: string) => (events: Event[]) => events.some((e) => e.type === type);
export const textDeltas = (events: Event[]) =>
  events.filter((e) => e.type === "message_update" && (e.assistantMessageEvent as Event).type === "text_delta").length;
