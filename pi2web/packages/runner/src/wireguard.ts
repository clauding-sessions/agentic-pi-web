// WireGuard on the remote PC (T12.6, PLAN §7.5, F3): the PC's key is made
// here and never leaves; `wireguard key` prints its public key for Settings ›
// Remote. The orchestrator's setup line (public values only) becomes this
// PC's wg-quick file, and the orchestrator's tunnel address is tried first
// from then on. The system's WireGuard builds the tunnel (`wg-quick up`).
import { join } from "node:path";
import {
  RunnerIdentity,
  decodeWireGuardSetup,
  generateWireGuardKeys,
  readPrivateFile,
  renderWgQuick,
  wireGuardPublicKey,
  writePrivateFile,
} from "@pi2web/remote-tls";

const KEY_FILE = "wireguard.key";
export const WG_CONFIG_FILE = "p2w0.conf";
/** A PC behind NAT keeps its mapping open, so the orchestrator can reach it. */
const KEEPALIVE_S = 25;

export class WireGuardSetupError extends Error {
  override name = "WireGuardSetupError";
}

/** This PC's WireGuard private key, made on first use. */
function privateKey(dir: string): { key: string; created: boolean } {
  const existing = readPrivateFile(join(dir, KEY_FILE))?.trim();
  if (existing) return { key: existing, created: false };
  const { privateKey: key } = generateWireGuardKeys();
  writePrivateFile(join(dir, KEY_FILE), `${key}\n`);
  return { key, created: true };
}

/** The public key to enter in Settings › Remote › WireGuard. */
export function wireguardPublicKey(dir: string): { publicKey: string; created: boolean } {
  const { key, created } = privateKey(dir);
  return { publicKey: wireGuardPublicKey(key), created };
}

/** Writes this PC's wg-quick file from the orchestrator's setup line; the runner tries the tunnel address first. */
export function wireguardSetup(dir: string, line: string): { file: string; publicKey: string; paired: boolean; address: string } {
  const setup = decodeWireGuardSetup(line);
  if (!setup) throw new WireGuardSetupError("That is not a WireGuard setup line from Settings › Remote (it starts with p2w-wg:).");
  const { key } = privateKey(dir);
  const publicKey = wireGuardPublicKey(key);
  if (publicKey === setup.publicKey) throw new WireGuardSetupError("The setup line names this PC's own key as the orchestrator's.");
  const file = join(dir, WG_CONFIG_FILE);
  writePrivateFile(
    file,
    renderWgQuick({
      comment: "Pi2Web runner: tunnel to the orchestrator",
      privateKey: key,
      address: `${setup.address}/32`,
      peers: [{ name: "Pi2Web orchestrator", publicKey: setup.publicKey, allowedIps: [`${setup.orchestrator}/32`], endpoint: setup.endpoint, keepalive: KEEPALIVE_S }],
    }),
  );
  const paired = new RunnerIdentity(dir).addAddress({ host: setup.orchestrator, port: setup.port });
  return { file, publicKey, paired, address: setup.address };
}
