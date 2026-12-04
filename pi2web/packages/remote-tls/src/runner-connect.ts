// The runner's side of a connection: TLS 1.3 to the orchestrator's listener,
// whose key must match a pin. Nothing is written before the pin matched.
import type { KeyObject } from "node:crypto";
import { connect, type TLSSocket } from "node:tls";
import type { ListenerAddress } from "@pi2web/remote-protocol";
import { keyPin } from "./certificates.ts";

export class PinMismatchError extends Error {
  override name = "PinMismatchError";
}

export interface PinnedConnectOptions {
  address: ListenerAddress;
  pins: readonly string[];
  /** The device key and certificate (PEM); omitted while pairing. */
  key?: string;
  cert?: string;
  timeoutMs?: number;
}

/** `peerKey`: the listener's key, read once here (the peer certificate is not always available later). */
export function connectPinned(options: PinnedConnectOptions): Promise<{ socket: TLSSocket; pin: string; peerKey: KeyObject }> {
  return new Promise((resolve, reject) => {
    const socket = connect({
      host: options.address.host,
      port: options.address.port,
      minVersion: "TLSv1.3",
      ...(options.key && options.cert ? { key: options.key, cert: options.cert } : {}),
      // The listener's certificate is self-signed and trusted by its key's pin
      // (checked below), not by a CA. This skips only the chain check: OpenSSL
      // still verifies the handshake signature, so the peer holds the pinned key.
      rejectUnauthorized: false,
    });
    socket.setTimeout(options.timeoutMs ?? 10_000, () => socket.destroy(new Error("The orchestrator did not answer in time.")));
    socket.once("error", reject);
    socket.once("secureConnect", () => {
      const peer = socket.getPeerX509Certificate();
      const pin = peer ? keyPin(peer.publicKey) : "";
      if (!peer || !options.pins.includes(pin)) {
        socket.destroy();
        reject(new PinMismatchError("The orchestrator's key does not match the pinned key: refusing to talk to it."));
        return;
      }
      socket.setTimeout(0);
      socket.removeListener("error", reject);
      resolve({ socket, pin, peerKey: peer.publicKey });
    });
  });
}
