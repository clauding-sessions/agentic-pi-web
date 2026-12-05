// An orchestrator (listener and connections) and a paired runner with the real
// system pi and the mock model, in temporary folders: the remote tests' setup.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMockLlm, writeMockAgentDir, type MockLlm, type MockLlmOptions } from "@pi2web/pi-rpc/testing";
import { OrchestratorRemote, RunnerIdentity, pairRunner } from "@pi2web/remote-tls";
import { DEFAULT_SETTINGS, Runner, writeSettings, type RunnerOptions, type RunnerSettings } from "@pi2web/runner";
import { systemPi } from "@pi2web/server/testing";
import { RemoteConnections } from "./connections.ts";
import { TransferOffers } from "./transfers.ts";
import type { SessionRecord } from "./session-stream.ts";

export const quiet = { info() {}, warn() {} };

export async function waitFor<T>(check: () => T | undefined | false, timeoutMs = 15_000, what = "a condition"): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export interface RemoteRig {
  root: string;
  project: string;
  llm: MockLlm;
  remote: OrchestratorRemote;
  connections: RemoteConnections;
  /** Files for the runner's transfer channels (T12.7). */
  offers: TransferOffers;
  runner: Runner;
  runnerDir: string;
  deviceId: string;
  port: number;
  /** Cuts the network: the listener stops and every connection drops. */
  cut(): Promise<void>;
  /** The listener is back on the same address. */
  restore(): Promise<void>;
  close(): Promise<void>;
}

export async function remoteRig(
  options: { llm?: MockLlmOptions; settings?: Partial<RunnerSettings>; runner?: Partial<RunnerOptions>; orchestratorNow?: () => Date; onPaired?: () => void } = {},
): Promise<RemoteRig> {
  const root = mkdtempSync(join(tmpdir(), "p2w-rig-"));
  const project = join(root, "project");
  mkdirSync(project);
  const llm = await startMockLlm(options.llm);
  writeMockAgentDir(join(root, "agent"), llm.baseUrl);

  const offers = new TransferOffers();
  const connections = new RemoteConnections("0.0.0-test", {
    renew: (deviceId, socket, publicKey, proof) => remote.renewDevice(deviceId, socket, publicKey, proof),
    log: quiet,
    onTransferChannel: (device, framed, minor, id, track, untrack) => offers.accept(device, framed, minor, id, track, untrack),
  });
  const remote: OrchestratorRemote = new OrchestratorRemote(join(root, "orchestrator"), {
    ...(options.orchestratorNow ? { now: options.orchestratorNow } : {}),
    onConnection: (device, socket) => void connections.accept(device, socket).catch(() => socket.destroy()),
  });
  const { port } = await remote.start({ host: "127.0.0.1", port: 0, pairingPort: 0 });

  const runnerDir = join(root, "runner");
  const invitation = await remote.createInvitation();
  const paired = pairRunner(new RunnerIdentity(runnerDir), { invitation: invitation.text, name: "Build box", software: "0.0.0-test", onVerification: () => undefined });
  await waitFor(() => remote.invitations.list().find((entry) => entry.id === invitation.id && entry.state === "claimed"), 5_000, "the pairing");
  const confirmed = remote.confirmPairing(invitation.id);
  if (!confirmed.ok) throw new Error(confirmed.message);
  const { deviceId } = await paired;
  writeSettings(runnerDir, { ...DEFAULT_SETTINGS, folders: [project], ...options.settings });
  options.onPaired?.();

  const runner = new Runner({
    dir: runnerDir,
    software: "0.0.0-test",
    piPath: systemPi,
    piVersion: "1.7.0",
    env: { PATH: process.env.PATH, HOME: root, PI_CODING_AGENT_DIR: join(root, "agent"), PI_OFFLINE: "1" },
    log: quiet,
    backoff: { baseMs: 50, capMs: 200 },
    ...options.runner,
  });
  runner.start();
  await waitFor(() => connections.online(deviceId), 10_000, "the runner's control channel");

  return {
    root,
    project,
    llm,
    remote,
    connections,
    offers,
    runner,
    runnerDir,
    deviceId,
    port,
    cut: () => remote.stop(),
    restore: async () => void (await remote.start({ host: "127.0.0.1", port, pairingPort: 0 })),
    async close() {
      await runner.close();
      offers.close();
      connections.close();
      await remote.close();
      await llm.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** pi's records of a stream, in order. */
export const frames = (records: readonly SessionRecord[]) => records.flatMap((record) => (record.type === "rpc" ? [record.frame as { type: string } & Record<string, unknown>] : []));
