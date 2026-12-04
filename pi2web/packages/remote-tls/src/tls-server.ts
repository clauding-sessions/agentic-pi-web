// What both listeners share: TLS 1.3 only, a short handshake deadline, and a
// cap on connections per address, counted from the TCP accept, so an
// unauthenticated peer cannot hold many half-open handshakes.
import { once } from "node:events";
import type { AddressInfo, Socket } from "node:net";
import type { Server, TlsOptions } from "node:tls";

export const TLS_BASE: TlsOptions = {
  minVersion: "TLSv1.3",
  // A peer has this long from TCP accept to a finished handshake.
  handshakeTimeout: 10_000,
};

export const MAX_CONNECTIONS_PER_ADDRESS = 32;
export const MAX_CONNECTIONS = 512;

export function limitConnections(server: Server, perAddress: number = MAX_CONNECTIONS_PER_ADDRESS): void {
  server.maxConnections = MAX_CONNECTIONS;
  const open = new Map<string, number>();
  server.on("connection", (socket: Socket) => {
    const address = socket.remoteAddress ?? "";
    const count = (open.get(address) ?? 0) + 1;
    if (count > perAddress) {
      socket.destroy();
      return;
    }
    open.set(address, count);
    socket.once("close", () => {
      const left = (open.get(address) ?? 1) - 1;
      if (left > 0) open.set(address, left);
      else open.delete(address);
    });
  });
}

export async function listenTls(server: Server, host: string, port: number): Promise<{ host: string; port: number }> {
  server.listen(port, host);
  await Promise.race([once(server, "listening"), once(server, "error").then(([error]) => Promise.reject(error))]);
  const address = server.address() as AddressInfo;
  return { host, port: address.port };
}

export async function closeTls(server: Server): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
