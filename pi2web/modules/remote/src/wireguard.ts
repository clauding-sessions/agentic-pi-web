// Settings › Remote › WireGuard (T12.6, PLAN §7.5): a tunnel for remote PCs
// outside the LAN. Pi2Web keeps the orchestrator's WireGuard key and the
// peers (one per PC: its public key and tunnel address) in `wireguard.json`
// beside the device list, and writes the wg-quick files; the system's
// WireGuard builds the tunnel. A PC's private key is made on the PC
// (`pi2web-runner wireguard key`); only its public key comes here. A peer is
// tied to the device that connects from its tunnel address.
import { join } from "node:path";
import {
  EndpointSchema,
  WireGuardKeySchema,
  encodeWireGuardSetup,
  generateWireGuardKeys,
  intToIp,
  ipToInt,
  parseTunnelNetwork,
  readJsonFile,
  renderWgQuick,
  tunnelHosts,
  wireGuardPublicKey,
  writeJsonFile,
} from "@pi2web/remote-tls";
import { fail } from "@pi2web/server";
import { z } from "zod";

const PeerSchema = z.strictObject({
  id: z.string().regex(/^wg-[a-z0-9]{1,16}$/),
  name: z.string().min(1).max(64),
  publicKey: WireGuardKeySchema,
  address: z.string().regex(/^\d+\.\d+\.\d+\.\d+$/),
  deviceId: z.string().regex(/^[\w-]{1,64}$/).optional(),
  createdAt: z.iso.datetime(),
});

const StateSchema = z.strictObject({
  version: z.literal(1),
  enabled: z.boolean(),
  network: z.string().max(32),
  listenPort: z.number().int().min(1).max(65535),
  endpoint: z.string().max(260),
  privateKey: WireGuardKeySchema.optional(),
  peers: z.array(PeerSchema).max(1000),
});
type State = z.infer<typeof StateSchema>;
export type WireGuardPeer = z.infer<typeof PeerSchema>;

export const WireGuardSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  network: z.string().max(32),
  listenPort: z.number().int().min(1).max(65535),
  endpoint: z.string().max(260),
});
export type WireGuardSettings = z.infer<typeof WireGuardSettingsSchema>;

export const PeerBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(64).regex(/^[^\r\n\0]+$/),
  publicKey: z.string().trim().pipe(WireGuardKeySchema),
});

const DEFAULTS: State = { version: 1, enabled: false, network: "10.77.0.0/24", listenPort: 51820, endpoint: "", peers: [] };

export class WireGuardConfig {
  private readonly file: string;

  constructor(dir: string) {
    this.file = join(dir, "wireguard.json");
  }

  private read(): State {
    try {
      return readJsonFile(this.file, StateSchema) ?? DEFAULTS;
    } catch {
      return DEFAULTS;
    }
  }

  /** The orchestrator's tunnel address while WireGuard is on. */
  get address(): string | undefined {
    const state = this.read();
    const network = state.enabled ? parseTunnelNetwork(state.network) : undefined;
    return network ? intToIp(tunnelHosts(network).first) : undefined;
  }

  save(settings: WireGuardSettings): void {
    const state = this.read();
    const network = parseTunnelNetwork(settings.network);
    if (!network) fail(400, "The tunnel network must be a private IPv4 network from /16 to /29, e.g. 10.77.0.0/24.");
    const cidr = `${intToIp(network.base)}/${network.bits}`;
    if (cidr !== state.network && state.peers.length > 0) fail(409, "Remove the peers before changing the tunnel network.");
    const endpoint = settings.endpoint.trim();
    if (settings.enabled && !EndpointSchema.safeParse(endpoint).success) fail(400, "Enter the endpoint the PCs reach this machine's WireGuard at, as host:port.");
    // The key is made once, on first use, and stays: the PCs' files name its public key.
    const privateKey = state.privateKey ?? (settings.enabled ? generateWireGuardKeys().privateKey : undefined);
    writeJsonFile(this.file, { ...state, enabled: settings.enabled, network: cidr, listenPort: settings.listenPort, endpoint, ...(privateKey ? { privateKey } : {}) });
  }

  addPeer(name: string, publicKey: string): WireGuardPeer {
    const state = this.read();
    const network = state.enabled ? parseTunnelNetwork(state.network) : undefined;
    if (!network || !state.privateKey) fail(409, "Turn on WireGuard first.");
    if (publicKey === wireGuardPublicKey(state.privateKey)) fail(400, "That is this orchestrator's own key.");
    if (state.peers.some((p) => p.publicKey === publicKey)) fail(409, "A peer with this key exists already.");
    const { first, last } = tunnelHosts(network);
    const taken = new Set(state.peers.map((p) => ipToInt(p.address)));
    let next = first + 1;
    while (next <= last && taken.has(next)) next++;
    if (next > last) fail(409, "The tunnel network has no free address left.");
    const peer: WireGuardPeer = { id: `wg-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name, publicKey, address: intToIp(next), createdAt: new Date().toISOString() };
    writeJsonFile(this.file, { ...state, peers: [...state.peers, peer] });
    return peer;
  }

  removePeer(id: string): boolean {
    const state = this.read();
    const peers = state.peers.filter((p) => p.id !== id);
    if (peers.length === state.peers.length) return false;
    writeJsonFile(this.file, { ...state, peers });
    return true;
  }

  /** A device connected from a peer's tunnel address: that peer is the device's. */
  linkDevice(deviceId: string, remoteAddress: string | undefined): void {
    const address = remoteAddress?.replace(/^::ffff:/, "");
    const state = this.read();
    const peer = state.peers.find((p) => p.address === address);
    if (!state.enabled || !peer || peer.deviceId === deviceId) return;
    writeJsonFile(this.file, { ...state, peers: state.peers.map((p) => (p === peer ? { ...p, deviceId } : p.deviceId === deviceId ? omitDevice(p) : p)) });
  }

  /** A revoked device's peer stays (its tunnel is the admin's), but no longer names the device. */
  forgetDevice(deviceId: string): void {
    const state = this.read();
    if (!state.peers.some((p) => p.deviceId === deviceId)) return;
    writeJsonFile(this.file, { ...state, peers: state.peers.map((p) => (p.deviceId === deviceId ? omitDevice(p) : p)) });
  }

  /** This machine's wg-quick file, with its private key: for `wg-quick up` here only. */
  orchestratorFile(): string {
    const state = this.read();
    const network = parseTunnelNetwork(state.network);
    if (!state.enabled || !network || !state.privateKey) fail(409, "Turn on WireGuard first.");
    return renderWgQuick({
      comment: "Pi2Web orchestrator (Settings > Remote > WireGuard)",
      privateKey: state.privateKey,
      address: `${intToIp(tunnelHosts(network).first)}/${network.bits}`,
      listenPort: state.listenPort,
      peers: state.peers.map((p) => ({ name: p.name, publicKey: p.publicKey, allowedIps: [`${p.address}/32`] })),
    });
  }

  /** The PC's setup line for `pi2web-runner wireguard setup`: public values only. */
  setupLine(peerId: string, remotePort: number): string {
    const state = this.read();
    const peer = state.peers.find((p) => p.id === peerId);
    const address = this.address;
    if (!peer) fail(404, "No WireGuard peer with this id.");
    if (!address || !state.privateKey) fail(409, "Turn on WireGuard first.");
    return encodeWireGuardSetup({ v: 1, publicKey: wireGuardPublicKey(state.privateKey), endpoint: state.endpoint, address: peer.address, orchestrator: address, port: remotePort });
  }

  view() {
    const state = this.read();
    return {
      enabled: state.enabled,
      network: state.network,
      listenPort: state.listenPort,
      endpoint: state.endpoint,
      address: this.address ?? null,
      publicKey: state.privateKey ? wireGuardPublicKey(state.privateKey) : null,
      peers: state.peers.map(({ id, name, publicKey, address, deviceId, createdAt }) => ({ id, name, publicKey, address, deviceId: deviceId ?? null, createdAt })),
    };
  }
}

function omitDevice(peer: WireGuardPeer): WireGuardPeer {
  const { deviceId: _deviceId, ...rest } = peer;
  return rest;
}
