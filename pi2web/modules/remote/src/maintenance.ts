// Keeping pi and the runners up to date (T12.7, PLAN §7.8). The orchestrator
// makes the scripts: install-runner.sh and update-runner.sh carry its own
// runner as an archive (the runner of this installation, versioned by its
// content), update-pi.sh names the pi version this orchestrator runs and the
// SHA-256 of its npm package. With a PC's remote maintenance on, it orders
// pi's package commands and the update scripts over the control channel;
// otherwise the PC's user runs them there. Each order is audited.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readJsonFile, writeJsonFile, type AuditLog } from "@pi2web/remote-tls";
import type { MethodResult, PiPackageCommand } from "@pi2web/remote-protocol";
import { buildRunnerArchive, piScript, runnerScript, type RunnerArchive, type Script, type ScriptName } from "@pi2web/runner/maintenance";
import { z } from "zod";
import { RemoteRequestError } from "./device-control.ts";
import type { RemoteConnections } from "./connections.ts";
import type { TransferOffers } from "./transfers.ts";

export const PI_PACKAGE = "@earendil-works/pi-coding-agent";
/** pi's package commands and the scripts may run for minutes on the PC (npm). */
const ORDER_TIMEOUT_MS = 15 * 60_000;

export class MaintenanceError extends Error {
  override name = "MaintenanceError";
  readonly status: 404 | 409 | 502;
  constructor(status: MaintenanceError["status"], message: string) {
    super(message);
    this.status = status;
  }
}

/** The SHA-256 of pi's npm package at `version`, as npm fetches it here (`npm pack`). */
export type PiPackageDigest = (version: string) => Promise<string>;

export function npmPackDigest(env: NodeJS.ProcessEnv): PiPackageDigest {
  return async (version) => {
    const dir = await mkdtemp(join(tmpdir(), "p2w-pi-pack-"));
    try {
      await new Promise<void>((resolve, reject) =>
        execFile("npm", ["pack", `${PI_PACKAGE}@${version}`, "--pack-destination", dir, "--silent"], { env, timeout: 120_000, maxBuffer: 1024 * 1024 }, (error) =>
          error ? reject(new MaintenanceError(502, `npm could not fetch ${PI_PACKAGE}@${version} here.`)) : resolve(),
        ),
      );
      const file = (await readdir(dir)).find((name) => name.endsWith(".tgz"));
      if (!file) throw new MaintenanceError(502, `npm did not fetch ${PI_PACKAGE}@${version}.`);
      return createHash("sha256").update(await readFile(join(dir, file))).digest("hex");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}

const PiDigestFile = z.strictObject({ version: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/) });

export interface MaintenanceOptions {
  /** `<state>/remote`: the pi package's checksum is kept there per version. */
  dir: string;
  connections: RemoteConnections;
  offers: TransferOffers;
  /** The pi this orchestrator runs (its version is the one PCs are brought to). */
  piVersion(): string | undefined;
  piDigest: PiPackageDigest;
  audit(): AuditLog | undefined;
  /** The runner archive; built from this installation by default (tests: an older runner). */
  archive?(): RunnerArchive;
}

type Order = MethodResult<"maintenance.run">;

export class RemoteMaintenance {
  private readonly options: MaintenanceOptions;
  private archive: RunnerArchive | undefined;
  private readonly piDigests = new Map<string, Promise<string>>();

  constructor(options: MaintenanceOptions) {
    this.options = options;
  }

  /** The runner archive of this installation, built on first use (a quarter second). */
  runnerArchive(): RunnerArchive {
    this.archive ??= this.options.archive?.() ?? buildRunnerArchive();
    return this.archive;
  }

  /** What the scripts install: this runner (null when it cannot be packed here) and this pi. */
  view(): { runner: string | null; pi: string | null } {
    let runner: string | null = null;
    try {
      runner = this.runnerArchive().version;
    } catch {
      // no runner to pack: the PCs keep theirs
    }
    return { runner, pi: this.options.piVersion() ?? null };
  }

  private piDigest(version: string): Promise<string> {
    const file = join(this.options.dir, "maintenance", `pi-${version}.json`);
    let known = this.piDigests.get(version);
    if (!known) {
      known = (async () => {
        const saved = readJsonFile(file, PiDigestFile);
        if (saved?.version === version) return saved.sha256;
        const sha256 = await this.options.piDigest(version);
        writeJsonFile(file, { version, sha256 });
        return sha256;
      })();
      known.catch(() => this.piDigests.delete(version));
      this.piDigests.set(version, known);
    }
    return known;
  }

  async script(name: ScriptName): Promise<Script> {
    if (name !== "update-pi.sh") return runnerScript(name, this.runnerArchive());
    const version = this.options.piVersion();
    if (!version) throw new MaintenanceError(409, "pi is not installed on this orchestrator, so there is no version to bring the PCs to.");
    return piScript({ version, sha256: await this.piDigest(version) });
  }

  private control(deviceId: string) {
    if (!this.options.connections.online(deviceId)) throw new MaintenanceError(409, "The remote PC is not connected.");
    const control = this.options.connections.control(deviceId);
    if (control.minor < 4) throw new MaintenanceError(409, "Update the runner on the remote PC (update-runner.sh): it does not take maintenance orders yet.");
    return control;
  }

  /** `pi list|install|remove|update` on the PC. */
  async pi(deviceId: string, command: PiPackageCommand, source: string | undefined): Promise<MethodResult<"maintenance.pi">> {
    const control = this.control(deviceId);
    try {
      const result = await control.request("maintenance.pi", { command, ...(source ? { source } : {}) }, ORDER_TIMEOUT_MS);
      if (command !== "list") this.options.audit()?.record("device.maintenance", { deviceId, command, source: source ?? null, exitCode: result.exitCode });
      return result;
    } catch (error) {
      throw this.refusal(deviceId, { command, source: source ?? null }, error);
    }
  }

  /** Sends update-runner.sh or update-pi.sh with its version and SHA-256; the runner checks and runs it. */
  async update(deviceId: string, target: "runner" | "pi"): Promise<Order & { version: string }> {
    const control = this.control(deviceId);
    const script = await this.script(target === "runner" ? "update-runner.sh" : "update-pi.sh");
    const offer = this.options.offers.offer(deviceId, script.bytes);
    const name = target === "runner" ? "update-runner" : "update-pi";
    try {
      const result = await control.request("maintenance.run", { script: name, version: script.version, ...offer }, ORDER_TIMEOUT_MS);
      this.options.audit()?.record("device.maintenance", { deviceId, script: name, version: script.version, exitCode: result.exitCode, restart: result.restart });
      return { ...result, version: script.version };
    } catch (error) {
      throw this.refusal(deviceId, { script: name, version: script.version }, error);
    } finally {
      this.options.offers.withdraw(offer.transferId);
    }
  }

  private refusal(deviceId: string, what: Record<string, string | null>, error: unknown): MaintenanceError {
    const code = error instanceof RemoteRequestError ? error.code : "failed";
    this.options.audit()?.record("device.maintenance_refused", { deviceId, ...what, code });
    if (!(error instanceof RemoteRequestError)) return error instanceof MaintenanceError ? error : new MaintenanceError(502, "The order failed.");
    return new MaintenanceError(code === "not_allowed" || code === "busy" ? 409 : 502, error.message);
  }
}
