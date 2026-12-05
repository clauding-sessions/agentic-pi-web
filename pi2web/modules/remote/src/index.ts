// Orchestrator mode (T12.2, PLAN §7): off from the start. Turned on, it opens
// the remote listener on one LAN or WireGuard address, separate from the web
// UI and the public listener; remote PCs join only by invitation.
//   GET    /api/remote                          settings, listener, devices, invitations, candidate addresses
//   PUT    /api/remote/settings                 { enabled, host, port, pairingPort }
//   POST   /api/remote/invitations              { minutes? } → { id, invitation, expiresAt }
//   DELETE /api/remote/invitations/:id          revoke an open invitation
//   POST   /api/remote/invitations/:id/confirm  the verification codes match → { deviceId }
//   POST   /api/remote/invitations/:id/reject
//   POST   /api/remote/devices/:id/revoke       closes its connections at once
//   PUT    /api/remote/devices/:id/models       { mode: own|orchestrator } the PC's LLM credentials (T12.6)
//   GET    /api/remote/audit?limit=
//   …/api/remote/wireguard*                     the tunnel for PCs outside the LAN (wireguard-routes.ts)
//   …/api/remote/scripts/*, …/devices/:id/pi|update  pi and the runner on the PCs (maintenance-routes.ts, T12.7)
import { existsSync } from "node:fs";
import { join } from "node:path";
import { OrchestratorRemote, RemoteError } from "@pi2web/remote-tls";
import { childEnv, fail, readJson, type P2wModule, type ServerContext } from "@pi2web/server";
import { z } from "zod";
import { TO_SERVER } from "@pi2web/bridge";
import { RemoteConnections } from "./connections.ts";
import { RemoteDelegation } from "./delegation.ts";
import { ModelProxy } from "./model-proxy.ts";
import { MODEL_MODES, ModelSettings } from "./model-settings.ts";
import { RemoteReads } from "./remote-reads.ts";
import { RemoteSessions } from "./session-host.ts";
import { RemoteTaskTool } from "./task-tool.ts";
import { WireGuardConfig } from "./wireguard.ts";
import { wireguardRoutes } from "./wireguard-routes.ts";
import { RemoteMaintenance, npmPackDigest, type MaintenanceOptions } from "./maintenance.ts";
import { maintenanceRoutes } from "./maintenance-routes.ts";
import { TransferOffers } from "./transfers.ts";
import { workspaceRoutes } from "./workspace-routes.ts";
import { RemoteSettingsSchema, candidateAddresses, readSettings, remoteDir, settingsProblem, writeSettings, type RemoteSettings } from "./settings.ts";

export { DEFAULT_PAIRING_PORT, DEFAULT_REMOTE_PORT, DEFAULT_SETTINGS, type RemoteSettings } from "./settings.ts";

const InvitationBody = z.strictObject({ minutes: z.number().int().min(1).max(10).optional() });
const IdSchema = z.string().regex(/^[\w-]{1,64}$/);
/** A WireGuard address whose tunnel was not up is tried again this often. */
const TUNNEL_RETRY_MS = 30_000;
const ModelModeBody = z.strictObject({ mode: z.enum(MODEL_MODES) });

class RemoteService {
  private readonly ctx: ServerContext;
  private remote: OrchestratorRemote | undefined;
  readonly connections: RemoteConnections;
  readonly reads: RemoteReads;
  readonly sessions: RemoteSessions;
  readonly delegation: RemoteDelegation;
  readonly modelSettings: ModelSettings;
  readonly models: ModelProxy;
  readonly wireguard: WireGuardConfig;
  readonly offers = new TransferOffers();
  readonly maintenance: RemoteMaintenance;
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
    this.reads = new RemoteReads(this.connections, () => this.activeDevices());
    this.sessions = new RemoteSessions({
      connections: this.connections,
      processes: ctx.processes,
      reads: this.reads,
      deviceName: (id) => this.activeDevices().find((d) => d.id === id)?.name,
      models: async (id) => (this.modelSettings.mode(id) === "orchestrator" ? this.models.choice() : undefined),
    });
    // Remote sessions open like local ones (T12.4); their ids and folders never reach the local file system.
    ctx.remote = this.sessions;
    ctx.processes.setRemoteHost(this.sessions);
    // Delegation (T12.5): the `remote_task` tool of this machine's sessions, and the workflow node through ctx.
    this.delegation = new RemoteDelegation({ connections: this.connections, processes: ctx.processes, devices: () => this.activeDevices() });
    ctx.remoteTasks = this.delegation;
    const tool = new RemoteTaskTool({
      delegation: this.delegation,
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
    if (problem) fail(400, problem);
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
    if (!remote?.address) fail(409, this.settings.enabled ? (this.problem ?? "The remote listener is not running.") : "Turn on orchestrator mode first.");
    return remote;
  }

  async close(): Promise<void> {
    await this.queue;
    clearInterval(this.tunnelRetry);
    this.modelSettings.flush();
    this.offers.close();
    this.connections.close();
    await this.remote?.close();
  }
}

export interface RemoteModuleOptions {
  /** The SHA-256 of pi's npm package (default: `npm pack` here); tests answer it. */
  piDigest?: MaintenanceOptions["piDigest"];
  /** The runner the scripts carry (default: this installation's); tests give an older one. */
  archive?: MaintenanceOptions["archive"];
}

export function createRemoteModule(options: RemoteModuleOptions = {}): P2wModule {
  let service: RemoteService | undefined;
  return {
    name: "remote",
    routes(app, ctx) {
      const remote = (service = new RemoteService(ctx, options));
      const param = (value: string | undefined) => {
        const parsed = IdSchema.safeParse(value);
        if (!parsed.success) fail(400, "Invalid id.");
        return parsed.data;
      };

      // Files, Git and folders of a remote PC: before the local modules' routes, which get every other path.
      workspaceRoutes(app, { connections: remote.connections, deviceName: (id) => remote.activeDevices().find((d) => d.id === id)?.name });

      app.get("/api/remote", (c) => c.json(remote.view()));
      app.put("/api/remote/settings", async (c) => {
        await remote.save(await readJson(c, RemoteSettingsSchema));
        return c.json(remote.view());
      });
      app.post("/api/remote/invitations", async (c) => {
        const { minutes } = await readJson(c, InvitationBody);
        try {
          const created = await remote.running().createInvitation((minutes ?? 10) * 60_000);
          return c.json({ id: created.id, invitation: created.text, expiresAt: created.expiresAt });
        } catch (error) {
          if (error instanceof RemoteError) fail(409, error.message);
          throw error;
        }
      });
      app.delete("/api/remote/invitations/:id", (c) => {
        if (!remote.running().revokeInvitation(param(c.req.param("id")))) fail(404, "No open invitation with this id.");
        return c.json({ ok: true });
      });
      app.post("/api/remote/invitations/:id/confirm", (c) => {
        const result = remote.running().confirmPairing(param(c.req.param("id")));
        if (!result.ok) fail(409, result.message);
        return c.json({ deviceId: result.deviceId });
      });
      app.post("/api/remote/invitations/:id/reject", (c) => {
        if (!remote.running().rejectPairing(param(c.req.param("id")))) fail(409, "No pairing waits for confirmation.");
        return c.json({ ok: true });
      });
      app.post("/api/remote/devices/:id/revoke", (c) => {
        const orchestrator = remote.existing();
        const id = param(c.req.param("id"));
        if (!orchestrator?.revokeDevice(id)) fail(404, "No active device with this id.");
        remote.connections.forget(id);
        remote.modelSettings.forget(id);
        remote.wireguard.forgetDevice(id);
        return c.json({ ok: true });
      });
      app.put("/api/remote/devices/:id/models", async (c) => {
        const id = param(c.req.param("id"));
        const { mode } = await readJson(c, ModelModeBody);
        const orchestrator = remote.existing();
        if (!orchestrator?.devices.list().some((d) => d.id === id && d.state === "active")) fail(404, "No active device with this id.");
        remote.modelSettings.setMode(id, mode);
        orchestrator.audit.record("device.models", { deviceId: id, mode });
        return c.json(remote.view());
      });
      maintenanceRoutes(app, {
        maintenance: remote.maintenance,
        device: (value) => {
          const id = param(value);
          if (!remote.activeDevices().some((d) => d.id === id)) fail(404, "No active device with this id.");
          return id;
        },
      });
      wireguardRoutes(app, {
        wireguard: remote.wireguard,
        audit: () => remote.existing()?.audit,
        remotePort: () => remote.existing()?.address?.port ?? remote.settings.port,
        apply: () => remote.applyTunnel(),
        view: () => remote.view(),
      });
      app.get("/api/remote/audit", (c) => {
        const limit = z.coerce.number().int().min(1).max(1000).catch(200).parse(c.req.query("limit"));
        return c.json({ entries: remote.existing()?.audit.read(limit) ?? [] });
      });
    },
    async start() {
      await service?.apply();
    },
    async close() {
      await service?.close();
    },
  };
}

export const remoteModule = createRemoteModule();
