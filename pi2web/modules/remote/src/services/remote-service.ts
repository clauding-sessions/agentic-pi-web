// Orchestrator mode (T12.2, PLAN §7): the remote listener, its devices and
// invitations, and what hangs off them: remote sessions in the process
// manager (T12.4), delegation (T12.5), the orchestrator's models and
// WireGuard (T12.6), maintenance (T12.7). Off from the start: nothing is made
// on disk before the mode is first turned on.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { TO_SERVER } from "@pi2web/bridge";
import { OrchestratorRemote, RemoteError, type AuditLog } from "@pi2web/remote-tls";
import { childEnv, ServiceError, type ServerContext } from "@pi2web/server";
import { DelegationStore } from "../models/delegation-store.ts";
import { ModelSettings, type ModelMode } from "../models/model-settings.ts";
import { candidateAddresses, readSettings, remoteDir, settingsProblem, writeSettings, type RemoteSettings } from "../models/remote-settings.ts";
import type { WireGuardSettings } from "../models/schemas.ts";
import { RemoteConnections } from "./connections.ts";
import { RemoteDelegation } from "./delegation.ts";
import { DelegationReports } from "./delegation-reports.ts";
import { RemoteMaintenance, npmPackDigest, type MaintenanceOptions } from "./maintenance.ts";
import { ModelProxy } from "./model-proxy.ts";
import { RemoteReads } from "./remote-reads.ts";
import { RemoteFiles } from "./remote-files.ts";
import { RemoteWorkspace } from "./remote-workspace.ts";
import { RemoteSessions } from "./session-host.ts";
import { RemoteTaskTool } from "./task-tool.ts";
import { TransferOffers } from "./transfers.ts";
import { WireGuardConfig } from "./wireguard.ts";

/** A WireGuard address whose tunnel was not up is tried again this often. */
const TUNNEL_RETRY_MS = 30_000;

export interface RemoteModuleOptions {
  /** The SHA-256 of pi's npm package (default: `npm pack` here); tests answer it. */
  piDigest?: MaintenanceOptions["piDigest"];
  /** The runner the scripts carry (default: this installation's); tests give an older one. */
  archive?: MaintenanceOptions["archive"];
}

export class RemoteService {
  private readonly ctx: ServerContext;
  private remote: OrchestratorRemote | undefined;
  readonly connections: RemoteConnections;
  readonly reads: RemoteReads;
  readonly sessions: RemoteSessions;
  readonly delegation: RemoteDelegation;
  private readonly reports: DelegationReports;
  readonly modelSettings: ModelSettings;
  readonly models: ModelProxy;
  readonly wireguard: WireGuardConfig;
  readonly offers = new TransferOffers();
  readonly maintenance: RemoteMaintenance;
  readonly workspace: RemoteWorkspace;
  readonly files: RemoteFiles;
  private tunnelRetry: NodeJS.Timeout | undefined;
  /** Why the listener is not running although the mode is on. */
  problem: string | undefined;
  private queue: Promise<void> = Promise.resolve();

  constructor(ctx: ServerContext, options: RemoteModuleOptions = {}) {
    this.ctx = ctx;
    // The PCs' LLM credentials (T12.6): their own logins, or this orchestrator's models through its pi.
    this.modelSettings = new ModelSettings(remoteDir(ctx.config.stateDir));
    this.wireguard = new WireGuardConfig(remoteDir(ctx.config.stateDir));
    this.models = new ModelProxy({
      processes: ctx.processes,
      settings: this.modelSettings,
      agentDir: ctx.config.piAgentDir,
      audit: (event, fields) => this.existing()?.audit.record(event, fields),
    });
    this.connections = new RemoteConnections(ctx.version, {
      renew: (deviceId, socket, publicKey, proof) => this.orchestrator().renewDevice(deviceId, socket, publicKey, proof),
      log: ctx.log,
      onUnknownRun: (deviceId, sessionId) => this.sessions.adopt(deviceId, sessionId),
      onModelChannel: (device, framed, minor, track, untrack) => this.models.accept(device, framed, minor, track, untrack),
      onTransferChannel: (device, framed, minor, id, track, untrack) => this.offers.accept(device, framed, minor, id, track, untrack),
    });
    this.maintenance = new RemoteMaintenance({
      dir: remoteDir(ctx.config.stateDir),
      connections: this.connections,
      offers: this.offers,
      piVersion: () => (ctx.pi.ok ? ctx.pi.version : undefined),
      piDigest: options.piDigest ?? npmPackDigest(childEnv(process.env)),
      audit: () => this.existing()?.audit,
      ...(options.archive ? { archive: options.archive } : {}),
    });
    this.workspace = new RemoteWorkspace({ connections: this.connections, deviceName: (id) => this.deviceName(id) });
    this.files = new RemoteFiles(this.connections);
    this.reads = new RemoteReads(this.connections, () => this.activeDevices());
    this.sessions = new RemoteSessions({
      connections: this.connections,
      processes: ctx.processes,
      reads: this.reads,
      deviceName: (id) => this.deviceName(id),
      models: async (id) => (this.modelSettings.mode(id) === "orchestrator" ? this.models.choice() : undefined),
    });
    // Remote sessions open like local ones (T12.4); their ids and folders never reach the local file system.
    ctx.remote = this.sessions;
    ctx.processes.setRemoteHost(this.sessions);
    // Delegation (T12.5): the `remote_task` tool of this machine's sessions, and the workflow node through ctx.
    this.delegation = new RemoteDelegation({ connections: this.connections, processes: ctx.processes, devices: () => this.activeDevices() });
    ctx.remoteTasks = this.delegation;
    // Runs that outlive their call report later; those open at the last stop are followed again (T12.5/1, T12.5/5).
    const store = new DelegationStore(remoteDir(ctx.config.stateDir));
    this.reports = new DelegationReports({ processes: ctx.processes, store, log: ctx.log, online: (id) => this.connections.online(id) });
    this.reports.recover();
    const tool = new RemoteTaskTool({
      delegation: this.delegation,
      store,
      reports: this.reports,
      enabled: () => this.settings.enabled,
      audit: (event, fields) => this.existing()?.audit.record(event, fields),
    });
    ctx.processes.onStart((proc) => {
      proc.bridge?.handle(TO_SERVER.remoteTools, () => tool.config(proc));
      proc.bridge?.handle(TO_SERVER.remoteCall, (params) => tool.call(proc, params));
      proc.bridge?.handle(TO_SERVER.remoteCancel, (params) => tool.cancel(proc, params));
    });
  }

  /** Paired devices that are not revoked; none while the mode was never on. */
  activeDevices(): { id: string; name: string }[] {
    return (this.existing()?.devices.list() ?? []).filter((d) => d.state === "active").map((d) => ({ id: d.id, name: d.name }));
  }

  /** The name of an active device; undefined for any other id. */
  private deviceName(id: string): string | undefined {
    return this.activeDevices().find((d) => d.id === id)?.name;
  }

  get settings(): RemoteSettings {
    return readSettings(this.ctx.config.stateDir);
  }

  private takenPorts(): number[] {
    return [this.ctx.config.port, ...(this.ctx.config.publicListener ? [this.ctx.config.publicListener.port] : [])].filter((port) => port !== 0);
  }

  /** The keys and the device list, created on first use only: nothing exists while the mode was never on. */
  orchestrator(): OrchestratorRemote {
    this.remote ??= new OrchestratorRemote(remoteDir(this.ctx.config.stateDir), {
      onConnection: (device, socket) => {
        this.wireguard.linkDevice(device.id, socket.remoteAddress);
        void this.connections.accept(device, socket).catch(() => socket.destroy());
      },
    });
    return this.remote;
  }

  /** The orchestrator if the mode is on or was on before (its devices stay listed and revocable). */
  existing(): OrchestratorRemote | undefined {
    if (this.remote) return this.remote;
    const wasOn = existsSync(join(remoteDir(this.ctx.config.stateDir), "ca.crt"));
    return this.settings.enabled || wasOn ? this.orchestrator() : undefined;
  }

  /** Applies the saved settings: stops the listeners, and starts them again if the mode is on. */
  apply(): Promise<void> {
    this.queue = this.queue.then(async () => {
      const settings = this.settings;
      clearInterval(this.tunnelRetry);
      await this.remote?.stop();
      this.connections.close();
      this.problem = settingsProblem(settings, this.takenPorts());
      if (!settings.enabled || this.problem) return;
      try {
        const tunnel = this.wireguard.address;
        await this.orchestrator().start({ ...settings, extraHosts: tunnel ? [tunnel] : [] });
        this.watchTunnel(tunnel);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        this.problem = error instanceof RemoteError ? error.message : `The remote listener cannot use ${settings.host}:${settings.port}${code ? ` (${code})` : ""}.`;
        this.ctx.log.warn(this.problem);
      }
    });
    return this.queue;
  }

  /** The tunnel may come up later (wg-quick up): its address is bound then. */
  private watchTunnel(tunnel: string | undefined): void {
    clearInterval(this.tunnelRetry);
    const remote = this.remote;
    if (tunnel && remote) this.tunnelRetry = setInterval(() => void remote.bindExtraHosts(), TUNNEL_RETRY_MS).unref();
  }

  /** WireGuard changed: the listener binds the tunnel address, or no more; its LAN address and connections stay. */
  applyTunnel(): Promise<void> {
    this.queue = this.queue.then(async () => {
      const tunnel = this.wireguard.address;
      if (!this.remote?.address) return;
      await this.remote.setExtraHosts(tunnel ? [tunnel] : []);
      this.watchTunnel(tunnel);
    });
    return this.queue;
  }

  async save(settings: RemoteSettings): Promise<void> {
    const problem = settingsProblem(settings, this.takenPorts());
    if (problem) throw new ServiceError("invalid", problem);
    writeSettings(this.ctx.config.stateDir, settings);
    this.orchestrator().audit.record("settings.changed", { enabled: settings.enabled, host: settings.host, port: settings.port, pairingPort: settings.pairingPort });
    await this.apply();
  }

  view() {
    const settings = this.settings;
    const remote = this.existing();
    return {
      settings,
      listening: remote?.address ?? null,
      pairing: remote?.pairingListening ?? false,
      problem: this.problem ?? null,
      pins: remote?.pki.listenerPins() ?? [],
      addresses: candidateAddresses(),
      devices: (remote?.devices.list() ?? []).map((device) => ({
        id: device.id,
        name: device.name,
        state: device.state,
        pairedAt: device.pairedAt,
        revokedAt: device.revokedAt ?? null,
        lastSeenAt: device.lastSeenAt ?? null,
        certificateExpires: device.certificates.at(-1)?.notAfter ?? null,
        online: this.connections.online(device.id),
        runner: this.runnerView(device.id),
        models: this.modelSettings.mode(device.id),
        usage: this.modelSettings.view(device.id),
        budget: this.modelSettings.budget(device.id) ?? null,
      })),
      invitations: remote?.invitations.list() ?? [],
      wireguard: { ...this.wireguard.view(), listening: !!remote?.address && remote.missingHosts.length === 0 },
      maintenance: this.maintenance.view(),
    };
  }

  /** What the device's runner reported last: versions, allowed folders, rights, its sessions' states. */
  private runnerView(deviceId: string) {
    const status = this.connections.control(deviceId).status;
    if (!status) return null;
    return {
      software: status.software,
      pi: status.pi,
      platform: status.platform,
      folders: status.folders,
      rights: status.rights ?? null,
      install: status.install ?? null,
      sessions: status.sessions.filter((s) => s.state !== "exited").length,
    };
  }

  running(): OrchestratorRemote {
    const remote = this.existing();
    if (!remote?.address) throw new ServiceError("conflict", this.settings.enabled ? (this.problem ?? "The remote listener is not running.") : "Turn on orchestrator mode first.");
    return remote;
  }

  // Invitations and pairing: only while the listener runs.

  async invite(minutes: number) {
    try {
      const created = await this.running().createInvitation(minutes * 60_000);
      return { id: created.id, invitation: created.text, expiresAt: created.expiresAt };
    } catch (error) {
      if (error instanceof RemoteError) throw new ServiceError("conflict", error.message);
      throw error;
    }
  }

  revokeInvitation(id: string): void {
    if (!this.running().revokeInvitation(id)) throw new ServiceError("not_found", "No open invitation with this id.");
  }

  /** The verification codes match: the PC becomes a device. */
  confirmPairing(id: string): string {
    const result = this.running().confirmPairing(id);
    if (!result.ok) throw new ServiceError("conflict", result.message);
    return result.deviceId;
  }

  rejectPairing(id: string): void {
    if (!this.running().rejectPairing(id)) throw new ServiceError("conflict", "No pairing waits for confirmation.");
  }

  // Devices.

  /** The id of a paired device that is not revoked. */
  activeDevice(id: string): string {
    if (!this.activeDevices().some((d) => d.id === id)) throw new ServiceError("not_found", "No active device with this id.");
    return id;
  }

  /** Revokes the device and closes its connections at once. */
  revokeDevice(id: string): void {
    if (!this.existing()?.revokeDevice(id)) throw new ServiceError("not_found", "No active device with this id.");
    this.connections.forget(id);
    this.modelSettings.forget(id);
    this.wireguard.forgetDevice(id);
  }

  /** Which LLM credentials the PC's sessions use (T12.6). */
  setModelMode(id: string, mode: ModelMode): void {
    this.modelSettings.setMode(this.activeDevice(id), mode);
    this.orchestrator().audit.record("device.models", { deviceId: id, mode });
  }

  /** A budget per calendar month for the orchestrator's models, or none (T11.1/6). */
  setModelBudget(id: string, budget: number | null): void {
    this.modelSettings.setBudget(this.activeDevice(id), budget);
    this.orchestrator().audit.record("device.budget", { deviceId: id, budget: budget ?? "none" });
  }

  auditEntries(limit: number) {
    return this.existing()?.audit.read(limit) ?? [];
  }

  // WireGuard (T12.6): every change is in the audit log, so orchestrator mode must have been on.

  async saveWireGuard(settings: WireGuardSettings): Promise<void> {
    const audit = this.#audit();
    this.wireguard.save(settings);
    audit.record("wireguard.changed", { enabled: settings.enabled, network: settings.network, listenPort: settings.listenPort });
    await this.applyTunnel();
  }

  /** A peer for a PC's public key, and the line `pi2web-runner wireguard setup` takes. */
  addPeer(name: string, publicKey: string) {
    const audit = this.#audit();
    const peer = this.wireguard.addPeer(name, publicKey);
    audit.record("wireguard.peer_added", { peer: peer.id, name, address: peer.address });
    return { peer, line: this.peerSetup(peer.id) };
  }

  removePeer(id: string): void {
    const audit = this.#audit();
    if (!this.wireguard.removePeer(id)) throw new ServiceError("not_found", "No WireGuard peer with this id.");
    audit.record("wireguard.peer_removed", { peer: id });
  }

  /** The PC connects over the tunnel to the remote listener's port. */
  peerSetup(id: string): string {
    return this.wireguard.setupLine(id, this.existing()?.address?.port ?? this.settings.port);
  }

  /** This machine's wg-quick file, with its private key. */
  wireguardFile(): string {
    const text = this.wireguard.orchestratorFile();
    this.#audit().record("wireguard.config_downloaded");
    return text;
  }

  #audit(): AuditLog {
    const audit = this.existing()?.audit;
    if (!audit) throw new ServiceError("conflict", "Turn on orchestrator mode first.");
    return audit;
  }

  async close(): Promise<void> {
    this.reports.close();
    await this.queue;
    clearInterval(this.tunnelRetry);
    this.modelSettings.flush();
    this.offers.close();
    this.connections.close();
    await this.remote?.close();
  }
}
