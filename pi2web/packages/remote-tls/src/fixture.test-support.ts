// An orchestrator and runners in temporary folders, for the tests of this package.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import type { DeviceRecord } from "./device-store.ts";
import { OrchestratorRemote } from "./orchestrator.ts";
import { RunnerIdentity } from "./runner-identity.ts";
import { pairRunner } from "./runner-pair.ts";

export interface Accepted {
  device: DeviceRecord;
  socket: TLSSocket;
}

export class Fixture {
  readonly root = mkdtempSync(join(tmpdir(), "p2w-remote-"));
  readonly accepted: Accepted[] = [];
  readonly remote: OrchestratorRemote;
  private runners = 0;

  constructor(options: { now?: () => Date } = {}) {
    this.remote = new OrchestratorRemote(join(this.root, "orchestrator"), {
      ...options,
      onConnection: (device, socket) => {
        this.accepted.push({ device, socket });
        // Stands in for the orchestrator's hello: the runner sees bytes only after the device list said yes.
        socket.write("hello");
      },
    });
  }

  async start(): Promise<void> {
    await this.remote.start({ host: "127.0.0.1", port: 0, pairingPort: 0 });
  }

  runner(): RunnerIdentity {
    return new RunnerIdentity(join(this.root, `runner-${++this.runners}`));
  }

  /** A runner paired the normal way: invitation, verification code, admin confirms. */
  async pairedRunner(name = "Build box"): Promise<{ runner: RunnerIdentity; deviceId: string; codes: { runner: string; orchestrator: string } }> {
    const runner = this.runner();
    const invitation = await this.remote.createInvitation();
    let runnerCode = "";
    const paired = pairRunner(runner, { invitation: invitation.text, name, software: "0.1.0", onVerification: (code) => (runnerCode = code) });
    const pending = await this.waitFor(() => this.remote.invitations.list().find((entry) => entry.id === invitation.id && entry.state === "claimed")?.pending);
    const confirmed = this.remote.confirmPairing(invitation.id);
    if (!confirmed.ok) throw new Error(confirmed.message);
    const state = await paired;
    return { runner, deviceId: state.deviceId, codes: { runner: runnerCode, orchestrator: pending.verification } };
  }

  async waitFor<T>(check: () => T | undefined, timeoutMs = 5_000): Promise<T> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const value = check();
      if (value !== undefined && value !== false) return value;
      if (Date.now() > until) throw new Error("Timed out waiting.");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  async close(): Promise<void> {
    await this.remote.close();
    rmSync(this.root, { recursive: true, force: true });
  }
}

/** What a connection attempt came to: the bytes the client saw before the socket closed. */
export function outcome(socket: TLSSocket, waitMs = 1_500): Promise<string> {
  return new Promise((resolve) => {
    let seen = "";
    const done = () => {
      clearTimeout(timer);
      resolve(seen);
    };
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(seen);
    }, waitMs);
    socket.on("data", (chunk: Buffer) => (seen += chunk.toString()));
    socket.on("error", () => undefined);
    socket.on("close", done);
  });
}
