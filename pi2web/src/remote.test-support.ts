/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// The whole app as orchestrator with a paired remote PC: every module, pairing
// through Settings › Remote on a fixed port (so turning the mode off and on
// again is a disconnect the runner recovers from), and a runner with the real
// system pi and the mock model. Shared by the remote acceptance tests.
import { mkdirSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { createRemoteModule, remoteModule } from "@pi2web/module-remote";
import { startMockLlm, writeMockAgentDir, type MockLlm, type MockLlmOptions } from "@pi2web/pi-rpc/testing";
import { RunnerIdentity, pairRunner } from "@pi2web/remote-tls";
import { DEFAULT_SETTINGS, Runner, writeSettings, type RunnerSettings } from "@pi2web/runner";
import type { ProcessManager } from "@pi2web/server";
import { realPiTestApp, systemPi, type RawCall } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

const quiet = { info() {}, warn() {} };
export const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

export async function until<T>(read: () => T | Promise<T>, what: string, ms = 30_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    const value = await read();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`timed out waiting for ${what}`);
}

type Call = (path: string, body?: unknown, method?: string) => Response | Promise<Response>;

/** A page's event stream, read in the background. */
export async function events(call: Call, sessionId: string) {
  const res = await call(`/api/agent/${sessionId}/events`);
  if (res.status !== 200) throw new Error(`events: ${res.status}`);
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  const seen: any[] = [];
  let buffer = "";
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const data = buffer.slice(0, end).split("\n").find((line) => line.startsWith("data: "))?.slice(6);
        buffer = buffer.slice(end + 2);
        if (data) seen.push(JSON.parse(data));
      }
    }
  })();
  return { seen, close: () => reader.cancel() };
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export interface RemotePcApp {
  root: string;
  home: string;
  /** The PC's allowed folder. */
  project: string;
  pcAgent: string;
  llm: MockLlm;
  call: Call;
  /** A raw request (multipart uploads). */
  raw: RawCall;
  processes: ProcessManager;
  runner: Runner;
  deviceId: string;
  /** Orchestrator mode off: the listener stops and the PC is out of reach; its pi works on. */
  cut(): Promise<void>;
  /** Mode on again on the same port; resolves once the runner is back. */
  restore(): Promise<void>;
}

export async function remotePcApp(
  t: TestContext,
  options: {
    llm?: MockLlmOptions;
    settings?: Partial<RunnerSettings>;
    /** The orchestrator's key for the mock model (default "mock-key"). */
    orchestratorKey?: string;
    /** The PC's pi has no models or logins of its own. */
    pcWithoutModels?: boolean;
    beforeRunner?(app: { project: string; pcAgent: string }): void;
  } = {},
): Promise<RemotePcApp> {
  const root = mkdtempSync(join(tmpdir(), "p2w-remote-app-"));
  const llm = await startMockLlm(options.llm);
  const home = join(root, "home");
  writeMockAgentDir(join(home, "agent"), llm.baseUrl, options.orchestratorKey);
  const pcAgent = join(root, "pc", "agent");
  if (options.pcWithoutModels) mkdirSync(pcAgent, { recursive: true });
  else writeMockAgentDir(pcAgent, llm.baseUrl);
  const project = join(root, "pc", "project");
  mkdirSync(project);
  options.beforeRunner?.({ project, pcAgent });

  const remote = createRemoteModule();
  const modules = [remote, ...MODULES.filter((m) => m !== remoteModule)];
  const { call, raw, processes } = realPiTestApp(t, modules, home, join(home, "agent"));
  const pc: { runner?: Runner } = {};
  t.after(async () => {
    await pc.runner?.close();
    await remote.close?.();
    await llm.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const port = await freePort();
  const settings = (enabled: boolean) => ({ enabled, host: "127.0.0.1", port, pairingPort: 0 });
  const put = async (enabled: boolean) => {
    const res = await call("/api/remote/settings", settings(enabled), "PUT");
    if (res.status !== 200) throw new Error(`settings: ${res.status} ${await res.text()}`);
  };
  await put(true);
  const invitation = await json(call("/api/remote/invitations", { minutes: 5 }));
  const runnerDir = join(root, "pc", "runner");
  const paired = pairRunner(new RunnerIdentity(runnerDir), { invitation: invitation.invitation, name: "Build box", software: "0.0.0-test", onVerification: () => undefined });
  await until(async () => (await json(call("/api/remote"))).invitations.find((i: any) => i.id === invitation.id)?.pending, "the pairing request");
  await json(call(`/api/remote/invitations/${invitation.id}/confirm`, {}));
  const { deviceId } = await paired;
  writeSettings(runnerDir, { ...DEFAULT_SETTINGS, folders: [project], ...options.settings });
  const runner = (pc.runner = new Runner({
    dir: runnerDir,
    software: "0.0.0-test",
    piPath: systemPi as string,
    piVersion: "1.7.0",
    env: { PATH: process.env.PATH, HOME: join(root, "pc"), PI_CODING_AGENT_DIR: pcAgent, PI_OFFLINE: "1" },
    log: quiet,
    backoff: { baseMs: 50, capMs: 200 },
  }));
  runner.start();
  const back = () => until(async () => (await json(call("/api/remote"))).devices.find((d: any) => d.id === deviceId && d.online && d.runner), "the runner");
  await back();

  return {
    root,
    home,
    project,
    pcAgent,
    llm,
    call,
    raw,
    processes,
    runner,
    deviceId,
    cut: () => put(false),
    restore: async () => {
      await put(true);
      await back();
    },
  };
}
