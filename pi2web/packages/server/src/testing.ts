// For module tests: the app with given modules on a process manager that runs
// the fake pi (`@pi2web/pi-rpc/testing`) or the real system pi. Not part of the
// running server.
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { RpcClient, type RpcClientOptions } from "@pi2web/pi-rpc";
import { FAKE_PI } from "@pi2web/pi-rpc/testing";
import { createApp, type P2wModule, type ServerContext } from "./app.ts";
import { DebugRegistry } from "./debug-registry.ts";
import { createPublicApp } from "./public-app.ts";
import { AuthThrottle, Authenticator } from "./auth.ts";
import { BridgeHost } from "@pi2web/bridge/host";
import { loadConfig } from "./config.ts";
import { resolvePiPath } from "@pi2web/pi-rpc";
import type { SubagentResolver } from "@pi2web/shared/subagent";
import { ProcessManager, type ProcessManagerOptions } from "./processes.ts";

export const systemPi = resolvePiPath(process.env);
export const skipWithoutPi = systemPi === undefined || spawnSync(systemPi, ["--version"]).status !== 0 ? "pi not installed" : false;

export type Call = (path: string, body?: unknown, method?: string, headers?: Record<string, string>) => Response | Promise<Response>;
const log = { info() {}, warn() {}, error() {} };

/** The fake pi's export: a page with a script, naming the session file and its line count. */
export async function fakeExportHtml(sessionFile: string, outputPath: string): Promise<void> {
  const lines = (await readFile(sessionFile, "utf8")).split("\n").filter(Boolean).length;
  await writeFile(outputPath, `<!doctype html><title>${sessionFile.split("/").pop()}</title><script>document.title = "ran"</script><p>${lines} lines</p>\n`);
}

/** The modules on the fake pi; `piPath` "" makes pi unavailable. */
export function fakePiTestApp(
  modules: P2wModule[],
  env: Record<string, string> = {},
  piPath = "/usr/bin/pi",
  options: Pick<ProcessManagerOptions, "exportHtml" | "runCli"> = {},
) {
  const processes = new ProcessManager({
    piPath,
    env: { PATH: process.env.PATH },
    idleTimeoutMs: 0,
    maxProcesses: 4,
    log,
    shutdownGraceMs: 500,
    createClient: (o: RpcClientOptions) => new RpcClient({ ...o, command: process.execPath, args: [FAKE_PI, ...o.args] }),
    // The fake pi has no one-off mode: side jobs such as a title fail quietly.
    runOnce: () => Promise.reject(new Error("no one-off runs on the fake pi")),
    exportHtml: options.exportHtml ?? (piPath ? fakeExportHtml : () => Promise.reject(new Error("pi is not available"))),
    runCli: options.runCli ?? (() => Promise.reject(new Error("no CLI runs on the fake pi"))),
  });
  return testApp(modules, { HOME: "/home/u", P2W_AUTH: "none", ...env }, processes);
}

/**
 * The modules on the system pi with its own agent dir and the bridge, as the server runs them; every pi stops after the test.
 * `subagentResolver` gets the manager, as src/main.ts wires it.
 */
export function realPiTestApp(
  t: { after(fn: () => unknown): void },
  modules: P2wModule[],
  home: string,
  agentDir: string,
  options: { subagentResolver?: (processes: ProcessManager, cwd: string) => SubagentResolver } = {},
) {
  const bridge = new BridgeHost({ log });
  const resolver = options.subagentResolver;
  const processes: ProcessManager = new ProcessManager({
    piPath: systemPi,
    bridge,
    env: { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
    idleTimeoutMs: 0,
    maxProcesses: 4,
    log,
    ...(resolver ? { subagentResolver: (cwd: string) => resolver(processes, cwd) } : {}),
  });
  t.after(async () => {
    await processes.closeAll();
    await bridge.close();
  });
  return testApp(modules, { HOME: home, PI_CODING_AGENT_DIR: agentDir, P2W_AUTH: "none", P2W_STATE_DIR: `${home}/.p2w-state` }, processes);
}

/** A raw request (multipart, ranges, streams) with the Host header the guard wants. */
export type RawCall = (path: string, init?: RequestInit) => Response | Promise<Response>;

function testApp(modules: P2wModule[], env: Record<string, string>, processes: ProcessManager): { call: Call; raw: RawCall; publicRaw: RawCall; processes: ProcessManager } {
  const ctx: ServerContext = { config: loadConfig(env), auth: new Authenticator(undefined, randomBytes(32)), throttle: new AuthThrottle(), log, pi: { ok: true, path: "/usr/bin/pi", version: "1.8.0" }, processes, debug: new DebugRegistry(), version: "test" };
  const server = createApp(ctx, modules);
  const publicApp = createPublicApp(ctx, modules);
  const call: Call = (path, body, method, headers) =>
    server.request(`http://127.0.0.1${path}`, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: { host: "127.0.0.1", ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const raw: RawCall = (path, init = {}) =>
    server.request(`http://127.0.0.1${path}`, { ...init, headers: { host: "127.0.0.1", ...(init.headers as Record<string, string> | undefined) } });
  // The public listener's app, as if on its own port (31416).
  const publicRaw: RawCall = (path, init = {}) => publicApp.fetch(new Request(`http://127.0.0.1:31416${path}`, init));
  return { call, raw, publicRaw, processes };
}
