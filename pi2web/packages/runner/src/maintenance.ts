// Maintenance on the orchestrator's order (PLAN §7.8, protocol 1.4): pi's
// package commands and the update scripts. Only while the PC's "remote
// maintenance" switch is on (Q2, threat model R13), except `pi list`. The
// runner builds every command itself: pi with fixed arguments and a checked
// source, or `sh <script> --from-runner` for a script that came over a
// transfer channel and matches the SHA-256 and version of the order. One at a
// time; each is audited (command and source, never the output).
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LIMITS, MAINTENANCE_OFF, type MethodParams, type MethodResult } from "@pi2web/remote-protocol";
import type { AuditLog } from "@pi2web/remote-tls";
import { RequestError } from "./control-error.ts";
import { staged, type Installation } from "./install.ts";
import type { RunnerSettings } from "./settings.ts";
import type { Expected } from "./transfer.ts";

const TIMEOUT_MS = 10 * 60_000;
/** How long an update waits for running sessions; with the script's 10 minutes it stays within the orchestrator's 15. */
export const UPDATE_WAIT_MS = 4 * 60_000;
const WAIT_STEP_MS = 1_000;

export interface MaintenanceHost {
  /** The runner's folder: the scripts wait there, private. */
  dir: string;
  settings(): RunnerSettings;
  piPath(): string | undefined;
  /** pi's environment (the runner's own variables removed). */
  env: NodeJS.ProcessEnv;
  audit: AuditLog;
  /** The file of transfer `id`, checked against `expected`. */
  receive(id: string, expected: Expected): Promise<Buffer>;
  /** Sessions in a run, starting or waiting for an answer: an update waits for them (T12.7/7). */
  workingSessions(): number;
  /** Ends the sessions that wait idle; the orchestrator resumes them on their next prompt. */
  stopIdleSessions(): Promise<void>;
  installation(): Installation | undefined;
  /** Started by systemd or launchd, which start it again after it exits. */
  service: boolean;
  /** pi may have changed: look for it and its version again. */
  refreshPi(): Promise<void>;
}

type Output = MethodResult<"maintenance.pi">;

// eslint-disable-next-line no-control-regex -- ANSI escape sequences start with ESC
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

/** Runs a command, its output merged and cut to its tail. */
export function runCommand(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number }): Promise<Output> {
  return new Promise((resolve) => {
    let text = "";
    let truncated = false;
    const max = LIMITS.maintenanceOutputChars;
    const take = (chunk: Buffer) => {
      text += chunk.toString("utf8");
      if (text.length > max * 2) {
        text = text.slice(-max);
        truncated = true;
      }
    };
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const timer = setTimeout(() => {
      take(Buffer.from("\nStopped: it took longer than 10 minutes.\n"));
      try {
        process.kill(-(child.pid as number), "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, options.timeoutMs ?? TIMEOUT_MS);
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const done = (exitCode: number) => {
      clearTimeout(timer);
      const clean = text.replace(ANSI, "");
      resolve({ exitCode, output: clean.slice(-max), truncated: truncated || clean.length > max });
    };
    child.once("error", () => done(-1));
    child.once("close", (code) => done(code ?? -1));
  });
}

export class Maintenance {
  private readonly host: MaintenanceHost;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly waitMs: number;
  /** An update waits or runs: no session starts meanwhile. */
  updating = false;

  constructor(host: MaintenanceHost, options: { waitMs?: number } = {}) {
    this.host = host;
    this.waitMs = options.waitMs ?? UPDATE_WAIT_MS;
  }

  /** Waits until no session works (new ones are held back), then ends the idle ones. */
  private async quiet(): Promise<void> {
    for (const end = Date.now() + this.waitMs; this.host.workingSessions() > 0; await new Promise((resolve) => setTimeout(resolve, WAIT_STEP_MS))) {
      if (Date.now() >= end) {
        throw new RequestError("busy", `Sessions still run on the remote PC after ${Math.round(this.waitMs / 60_000)} minutes; update it once they have ended.`);
      }
    }
    await this.host.stopIdleSessions();
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private requireSwitch(what: Record<string, string>): void {
    if (this.host.settings().maintenance) return;
    this.host.audit.record("maintenance.refused", { ...what, reason: "off" });
    throw new RequestError("not_allowed", MAINTENANCE_OFF);
  }

  /** `pi list|install|remove|update` (packages only: `--extension(s)`, never pi itself). */
  pi(params: MethodParams<"maintenance.pi">): Promise<Output> {
    const { command, source } = params;
    if (command !== "list") this.requireSwitch({ command, ...(source ? { source } : {}) });
    const piPath = this.host.piPath();
    if (!piPath) throw new RequestError("failed", "pi is not installed on the remote PC.");
    const args =
      command === "list" ? ["list", "--no-approve"]
      : command === "update" ? (source ? ["update", "--no-approve", "--extension", source] : ["update", "--extensions", "--no-approve"])
      : [command, "--no-approve", source as string];
    return this.serial(async () => {
      const result = await runCommand(piPath, args, { cwd: this.host.dir, env: { ...this.host.env, FORCE_COLOR: "0", NO_COLOR: "1" } });
      if (command !== "list") this.host.audit.record("maintenance.pi", { command, ...(source ? { source } : {}), exitCode: result.exitCode });
      return result;
    });
  }

  /** An update script from the orchestrator: received, checked, run. */
  run(params: MethodParams<"maintenance.run">): Promise<MethodResult<"maintenance.run">> {
    const { script, version } = params;
    this.requireSwitch({ script, version });
    const install = this.host.installation();
    if (script === "update-runner") {
      if (!install) throw new RequestError("not_allowed", "This runner does not run from a copy that install-runner.sh made; update it the way it was installed.");
      if (!this.host.service) throw new RequestError("not_allowed", "This runner does not run as a service, so nothing would start it again; run update-runner.sh on the PC.");
    }
    return this.serial(async () => {
      // The script first, while the orchestrator offers it; then the wait for running sessions.
      const bytes = await this.receiveScript(params);
      this.updating = true;
      try {
        await this.quiet();
        return await this.runScript(params, install, bytes);
      } finally {
        this.updating = false;
      }
    });
  }

  private async receiveScript(params: MethodParams<"maintenance.run">): Promise<Buffer> {
    const { script, version, sha256, size, transferId } = params;
    let bytes: Buffer;
    try {
      bytes = await this.host.receive(transferId, { size, sha256 });
    } catch (error) {
      this.host.audit.record("maintenance.refused", { script, version, reason: "transfer" });
      throw new RequestError("invalid_params", `The script was not kept: ${error instanceof Error ? error.message : "the transfer failed."}`);
    }
    const marker = script === "update-runner" ? `\nVERSION='${version}'\n` : `\nPI_VERSION='${version}'\n`;
    if (!bytes.toString("utf8").includes(marker)) {
      this.host.audit.record("maintenance.refused", { script, version, reason: "version" });
      throw new RequestError("invalid_params", `The script does not install version ${version}; nothing was run.`);
    }
    return bytes;
  }

  private async runScript(params: MethodParams<"maintenance.run">, install: Installation | undefined, bytes: Buffer): Promise<MethodResult<"maintenance.run">> {
    const { script, version, sha256 } = params;
    const folder = join(this.host.dir, "maintenance");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(folder, 0o700);
    const file = join(folder, `${script}-${randomBytes(6).toString("hex")}.sh`);
    writeFileSync(file, bytes, { mode: 0o600 });
    this.host.audit.record("maintenance.script", { script, version, sha256 });
    const env = { ...this.host.env, P2W_NODE: process.execPath, ...(install ? { P2W_RUNNER_HOME: install.home } : {}) };
    let result: Output;
    try {
      result = await runCommand("/bin/sh", [file, "--from-runner"], { cwd: this.host.dir, env });
    } finally {
      rmSync(file, { force: true });
    }
    this.host.audit.record("maintenance.script.ended", { script, version, exitCode: result.exitCode });
    if (script === "update-pi") await this.host.refreshPi();
    const restart = script === "update-runner" && result.exitCode === 0 && install !== undefined && staged(install) === version;
    return { ...result, restart };
  }
}
