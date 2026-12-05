// Files the orchestrator sends to one device over a transfer channel (T12.7:
// update scripts). An offer names the device, the bytes and their SHA-256;
// the control request that needs it carries the id, and the runner opens the
// channel. An offer is used once and expires; another device's id, an unknown
// one or a used one is refused with `unknown_transfer`.
import { createHash, randomBytes } from "node:crypto";
import { CHANNELS, LIMITS, type TransferMessage } from "@pi2web/remote-protocol";
import { Link, type DeviceRecord, type FramedSocket, type LinkTiming } from "@pi2web/remote-tls";

export interface TransferOffer {
  transferId: string;
  size: number;
  sha256: string;
}

interface Offer extends TransferOffer {
  deviceId: string;
  bytes: Buffer;
  timer: NodeJS.Timeout;
}

const OFFER_MS = 5 * 60_000;

export class TransferOffers {
  private readonly offers = new Map<string, Offer>();
  private readonly timing: Partial<LinkTiming>;

  constructor(timing: Partial<LinkTiming> = {}) {
    this.timing = timing;
  }

  offer(deviceId: string, bytes: Buffer): TransferOffer {
    const transferId = randomBytes(12).toString("base64url");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const timer = setTimeout(() => this.offers.delete(transferId), OFFER_MS);
    timer.unref();
    this.offers.set(transferId, { transferId, deviceId, bytes, sha256, size: bytes.length, timer });
    return { transferId, size: bytes.length, sha256 };
  }

  /** Withdraws an offer the runner did not take. */
  withdraw(transferId: string): void {
    const offer = this.offers.get(transferId);
    if (!offer) return;
    clearTimeout(offer.timer);
    this.offers.delete(transferId);
  }

  /** A transfer channel of `device`: sends the offered file, chunk by chunk, then `end`. */
  accept(device: DeviceRecord, framed: FramedSocket, minor: number, transferId: string, track: (link: Link<{ type: string }>) => void, untrack: (link: Link<{ type: string }>) => void): void {
    const offer = this.offers.get(transferId);
    if (!offer || offer.deviceId !== device.id) return framed.finish({ type: "refuse", reason: "unknown_transfer", message: "No such transfer on this orchestrator." });
    this.withdraw(transferId);
    framed.send({ type: "welcome", kind: "transfer", minor });
    framed.maxFrameBytes = CHANNELS.transfer.maxFrameBytes;
    const link: Link<TransferMessage> = new Link(framed, {
      schema: CHANNELS.transfer.toOrchestrator,
      timing: this.timing,
      onMessage: (message) => {
        if (message.type === "ack" && message.seq === seq) link.close("shutdown");
        if (message.type === "abort") link.close("shutdown");
      },
      onClose: () => untrack(link),
    });
    track(link);
    let seq = 0;
    for (let at = 0; at < offer.bytes.length; at += LIMITS.transferChunkBytes) {
      link.send({ type: "chunk", seq: ++seq, data: offer.bytes.subarray(at, at + LIMITS.transferChunkBytes).toString("base64") });
    }
    link.send({ type: "end", seq: ++seq, size: offer.size, sha256: offer.sha256 });
  }

  close(): void {
    for (const offer of this.offers.values()) clearTimeout(offer.timer);
    this.offers.clear();
  }
}
