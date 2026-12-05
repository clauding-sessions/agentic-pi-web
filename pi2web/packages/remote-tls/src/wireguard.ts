// WireGuard for remote PCs outside the LAN (T12.6, PLAN §7.5, F3). Pi2Web
// makes keys and wg-quick files; the tunnel itself is the system's WireGuard
// (`wg-quick up`), so Pi2Web needs no root. Each side makes its own key: the
// orchestrator's stays on the orchestrator, the PC's on the PC; only public
// keys cross. The orchestrator hands a PC a setup line (`p2w-wg:…`) with its
// public key, endpoint and the tunnel addresses, no secret; the runner turns
// it into its wg-quick file with its own private key.
//
// Everything that ends up in a wg-quick file is checked to its exact shape
// first: a value with a newline or a `[` could add a section of its own.
import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { isIP } from "node:net";
import { z } from "zod";

/** A WireGuard key: 32 bytes in base64. */
export const WireGuardKeySchema = z.string().regex(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$/, "Not a WireGuard key.");

/** An IPv4 tunnel address in a private range. */
export const TunnelAddressSchema = z
  .string()
  .refine((value) => isIP(value) === 4, "Not an IPv4 address.")
  .refine((value) => isPrivateV4(value), "Not a private address.");

/** Where a PC reaches the orchestrator's WireGuard: a host name or IP literal and a UDP port. */
export const EndpointSchema = z
  .string()
  .max(260)
  .regex(/^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+):\d{1,5}$/, "Write the endpoint as host:port.")
  .refine((value) => {
    const port = Number(value.slice(value.lastIndexOf(":") + 1));
    return port >= 1 && port <= 65535;
  }, "The endpoint's port must be 1–65535.");

const SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");
const PKCS8_PREFIX = Buffer.from("302e020100300506032b656e04220420", "hex");

function isPrivateV4(address: string): boolean {
  const [a = -1, b = -1] = address.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** A new X25519 key pair in WireGuard's format (what `wg genkey | wg pubkey` gives). */
export function generateWireGuardKeys(): { privateKey: string; publicKey: string } {
  const { privateKey } = generateKeyPairSync("x25519");
  const raw = (privateKey.export({ type: "pkcs8", format: "der" }) as Buffer).subarray(PKCS8_PREFIX.length);
  // WireGuard clamps the scalar when it uses it; clamping here gives the same key `wg genkey` would write.
  raw.writeUInt8(raw.readUInt8(0) & 248, 0);
  raw.writeUInt8((raw.readUInt8(31) & 127) | 64, 31);
  const clamped = raw.toString("base64");
  return { privateKey: clamped, publicKey: wireGuardPublicKey(clamped) };
}

/** The public key of a WireGuard private key (`wg pubkey`). */
export function wireGuardPublicKey(privateKey: string): string {
  const raw = Buffer.from(WireGuardKeySchema.parse(privateKey), "base64");
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, raw]), format: "der", type: "pkcs8" });
  return (createPublicKey(key).export({ type: "spki", format: "der" }) as Buffer).subarray(SPKI_PREFIX.length).toString("base64");
}

/** The IPv4 tunnel network, e.g. 10.77.0.0/24: private, /16 to /29. */
export function parseTunnelNetwork(cidr: string): { base: number; bits: number } | undefined {
  const [, ip, prefix] = /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(cidr) ?? [];
  if (!ip || !prefix || isIP(ip) !== 4 || !isPrivateV4(ip)) return undefined;
  const bits = Number(prefix);
  if (bits < 16 || bits > 29) return undefined;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return { base: (ipToInt(ip) & mask) >>> 0, bits };
}

export const ipToInt = (ip: string): number => ip.split(".").reduce((n, part) => ((n << 8) | Number(part)) >>> 0, 0);
export const intToIp = (n: number): string => [24, 16, 8, 0].map((shift) => (n >>> shift) & 255).join(".");

/** The tunnel's host addresses in order (the first is the orchestrator's); network and broadcast left out. */
export function tunnelHosts(network: { base: number; bits: number }): { first: number; last: number } {
  return { first: network.base + 1, last: network.base + 2 ** (32 - network.bits) - 2 };
}

export interface WgQuickPeer {
  /** A comment line naming the peer. */
  name?: string;
  publicKey: string;
  allowedIps: string[];
  endpoint?: string;
  keepalive?: number;
}

const CommentSchema = z.string().max(64).regex(/^[^\r\n\0]*$/);
const AllowedIpSchema = z.string().regex(/^\d+\.\d+\.\d+\.\d+\/\d{1,2}$/);

/** A wg-quick file; each value is checked, so none can add a line or a section. */
export function renderWgQuick(config: { comment: string; privateKey: string; address: string; listenPort?: number; peers: WgQuickPeer[] }): string {
  const lines = [`# ${CommentSchema.parse(config.comment)}`, "[Interface]", `PrivateKey = ${WireGuardKeySchema.parse(config.privateKey)}`, `Address = ${AllowedIpSchema.parse(config.address)}`];
  if (config.listenPort !== undefined) lines.push(`ListenPort = ${z.number().int().min(1).max(65535).parse(config.listenPort)}`);
  for (const peer of config.peers) {
    lines.push("", "[Peer]");
    if (peer.name) lines.push(`# ${CommentSchema.parse(peer.name)}`);
    lines.push(`PublicKey = ${WireGuardKeySchema.parse(peer.publicKey)}`, `AllowedIPs = ${peer.allowedIps.map((ip) => AllowedIpSchema.parse(ip)).join(", ")}`);
    if (peer.endpoint) lines.push(`Endpoint = ${EndpointSchema.parse(peer.endpoint)}`);
    if (peer.keepalive) lines.push(`PersistentKeepalive = ${z.number().int().min(1).max(600).parse(peer.keepalive)}`);
  }
  return `${lines.join("\n")}\n`;
}

/** What a PC needs to set up its side: no secret. */
export const WireGuardSetupSchema = z.strictObject({
  v: z.literal(1),
  /** The orchestrator's public key and where its WireGuard listens. */
  publicKey: WireGuardKeySchema,
  endpoint: EndpointSchema,
  /** The PC's tunnel address and the orchestrator's. */
  address: TunnelAddressSchema,
  orchestrator: TunnelAddressSchema,
  /** The remote listener's port on the orchestrator's tunnel address. */
  port: z.number().int().min(1).max(65535),
});
export type WireGuardSetup = z.infer<typeof WireGuardSetupSchema>;

const PREFIX = "p2w-wg:";

export function encodeWireGuardSetup(setup: WireGuardSetup): string {
  return PREFIX + Buffer.from(JSON.stringify(WireGuardSetupSchema.parse(setup))).toString("base64url");
}

export function decodeWireGuardSetup(text: string): WireGuardSetup | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith(PREFIX) || trimmed.length > 2_000) return undefined;
  try {
    const parsed = WireGuardSetupSchema.safeParse(JSON.parse(Buffer.from(trimmed.slice(PREFIX.length), "base64url").toString("utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
