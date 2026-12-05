// Receiving one file from the orchestrator on a transfer channel (protocol
// 1.0, first used by T12.7 for update scripts): numbered chunks, then `end`
// with the size and SHA-256 of the whole. The runner keeps the bytes only if
// they match `end` and what the control request announced; otherwise it
// aborts and nothing is kept.
import { createHash } from "node:crypto";
import { CHANNELS, LIMITS, type TransferMessage } from "@pi2web/remote-protocol";
import { Link, type LinkTiming } from "@pi2web/remote-tls";
import type { OpenedChannel } from "./channel.ts";

export class TransferError extends Error {
  override name = "TransferError";
}

export interface Expected {
  size: number;
  sha256: string;
}

const TRANSFER_TIMEOUT_MS = 5 * 60_000;

export function receiveTransfer(opened: OpenedChannel, expected: Expected, timing: Partial<LinkTiming> = {}): Promise<Buffer> {
  if (opened.welcome.kind !== "transfer") throw new TransferError("Unexpected welcome.");
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let seq = 0;
    let settled = false;
    const finish = (error: Error | undefined, bytes?: Buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        if (link.open) link.send({ type: "abort", message: error.message.slice(0, LIMITS.messageChars) });
        link.close("shutdown");
        reject(error);
      } else {
        link.close("shutdown");
        resolve(bytes as Buffer);
      }
    };
    const timer = setTimeout(() => finish(new TransferError("The transfer took too long.")), TRANSFER_TIMEOUT_MS);
    const link: Link<TransferMessage> = new Link(opened.framed, {
      schema: CHANNELS.transfer.toRunner,
      timing,
      onMessage: (message) => {
        if (message.type === "abort") return finish(new TransferError(`The orchestrator gave up: ${message.message}`));
        if (message.type === "chunk") {
          if (message.seq !== seq + 1) return finish(new TransferError("A chunk is missing."));
          seq = message.seq;
          const data = Buffer.from(message.data, "base64");
          size += data.length;
          if (size > expected.size) return finish(new TransferError("The file is larger than announced."));
          chunks.push(data);
          return;
        }
        if (message.type !== "end") return;
        if (message.seq !== seq + 1) return finish(new TransferError("A chunk is missing."));
        const bytes = Buffer.concat(chunks);
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        if (bytes.length !== message.size || sha256 !== message.sha256) return finish(new TransferError("The file does not match its end frame."));
        if (bytes.length !== expected.size || sha256 !== expected.sha256) return finish(new TransferError("The file does not match the announced SHA-256."));
        link.send({ type: "ack", seq: message.seq });
        finish(undefined, bytes);
      },
      onClose: () => finish(new TransferError("The transfer was cut off.")),
    });
  });
}
