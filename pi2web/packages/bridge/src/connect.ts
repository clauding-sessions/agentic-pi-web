// The extension's end of the channel: connect, prove the secret, wait for the
// server's welcome. Anything else ends in no connection, never in an error
// that would disturb pi.
import { createConnection } from "node:net";
import type { Credentials } from "./handoff.ts";
import { BRIDGE_PROTOCOL, Peer, parseServerFrame, readFrames, writeFrame, type RequestHandler } from "./wire.ts";

/** The server's messages stay small; a bigger line means something is wrong. */
const MAX_LINE_BYTES = 4 * 1024 * 1024;

export function connect(credentials: Credentials, handlers: ReadonlyMap<string, RequestHandler>, timeoutMs: number): Promise<Peer | undefined> {
  return new Promise((resolve) => {
    const socket = createConnection(credentials.socket);
    let peer: Peer | undefined;
    const timer = setTimeout(() => socket.destroy(), timeoutMs);
    timer.unref();
    socket.once("error", () => socket.destroy());
    socket.once("close", () => {
      clearTimeout(timer);
      if (!peer) resolve(undefined);
    });
    socket.once("connect", () => writeFrame(socket, { t: "hello", v: BRIDGE_PROTOCOL, token: credentials.token, pid: process.pid }));
    readFrames(socket, MAX_LINE_BYTES, parseServerFrame, (frame) => {
      if (peer) return peer.receive(frame);
      if (frame.t !== "welcome") return void socket.destroy();
      clearTimeout(timer);
      peer = new Peer(socket, handlers);
      // The open socket must not keep pi alive once it wants to exit.
      socket.unref();
      resolve(peer);
    });
  });
}
