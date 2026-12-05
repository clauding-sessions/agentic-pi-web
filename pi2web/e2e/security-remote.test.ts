/* eslint-disable @typescript-eslint/no-explicit-any -- the test reads JSON answers by path */
// T11.1: the bypass attempts of threat-model-remote.md §8, repeated live
// against the remote listeners of the real server (`node src/main.ts`):
// addresses, the pairing listener and its code, the TLS handshake (no
// certificate, foreign CA, expired, unknown, revoked, the listener's own
// certificate, TLS 1.2), and frames from a paired device (oversized, wrong
// protocol version, unknown field). The runner pairs in this process over TCP.
// Runner-side checks (pin, a device certificate as server, a replayed command
// id) run against real sockets in packages/remote-tls and packages/runner.
// Run by `npm run test:slow`.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { connect as tcpConnect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { connect, type TLSSocket } from "node:tls";
import { LIMITS, PROTOCOL_VERSION } from "@pi2web/remote-protocol";
import { CA_NAME, PairingError, RunnerIdentity, createCertificate, decodeInvitation, encodeInvitation, generateKeyPair, pairRunner } from "@pi2web/remote-tls";
import { AUTH, JSON_AUTH, PASSWORD, baseEnv, freePort, http, machine, running, until } from "./security/support.ts";

const DAY = 24 * 60 * 60_000;
const pem = (key: ReturnType<typeof generateKeyPair>["privateKey"]) => key.export({ type: "pkcs8", format: "pem" }) as string;

function tcpOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = tcpConnect(port, "127.0.0.1");
    socket.once("connect", () => (socket.destroy(), resolve(true)));
    socket.once("error", () => resolve(false));
  });
}

/** Every file below `dir`, with its mode. */
function modes(dir: string): { path: string; mode: number; dir: boolean }[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).map((entry) => {
    const stat = statSync(join(dir, entry));
    return { path: entry, mode: stat.mode & 0o777, dir: stat.isDirectory() };
  });
}

interface Seen {
  /** The frames the orchestrator sent, decoded. */
  frames: any[];
  /** Whether the orchestrator closed the connection (rather than the probe after 3 s). */
  closed: boolean;
}

/** Connects to the main listener with these credentials, lets `act` write after the orchestrator's hello, and reports what came back. */
function probe(port: number, credentials: { key?: string; cert?: string; maxVersion?: "TLSv1.2" }, act?: (socket: TLSSocket) => void): Promise<Seen> {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port, rejectUnauthorized: false, ...credentials });
    let buffer = Buffer.alloc(0);
    const seen: Seen = { frames: [], closed: false };
    let acted = false;
    const done = () => {
      clearTimeout(timer);
      seen.closed = true;
      resolve(seen);
    };
    const timer = setTimeout(() => {
      socket.removeAllListeners("close");
      socket.destroy();
      resolve(seen);
    }, 3_000);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32BE(0)) {
        const length = buffer.readUInt32BE(0);
        seen.frames.push(JSON.parse(buffer.subarray(4, 4 + length).toString("utf8")));
        buffer = buffer.subarray(4 + length);
      }
      if (!acted && seen.frames.length > 0 && act) {
        acted = true;
        act(socket);
      }
    });
    socket.on("error", () => undefined);
    socket.on("close", done);
  });
}

function frame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

const runnerHello = (extra: Record<string, unknown> = {}) => ({ type: "hello", role: "runner", protocol: PROTOCOL_VERSION, software: "probe", pi: null, channel: { kind: "control" }, ...extra });

test("the remote listeners: addresses, pairing, the TLS handshake and frames from a paired device (threat-model-remote §8)", { timeout: 180_000 }, async (t) => {
  const m = machine(t);
  const runnerDir = mkdtempSync(join(tmpdir(), "p2w-sec-runner-"));
  t.after(() => rm(runnerDir, { recursive: true, force: true }));
  const server = await running(t, baseEnv(m, { P2W_PORT: String(await freePort()), P2W_PUBLIC_PORT: "off", P2W_PASSWORD: PASSWORD }));
  const api = async (path: string, body?: unknown, method?: string) => {
    const answer = await http(server.port, { method: method ?? (body === undefined ? "GET" : "POST"), path, headers: body === undefined ? AUTH : JSON_AUTH, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: answer.status, json: () => JSON.parse(answer.body), body: answer.body };
  };
  const view = async () => (await api("/api/remote")).json();
  const port = await freePort();
  const pairingPort = await freePort();

  // §5.5: never on every address or a public one.
  for (const host of ["0.0.0.0", "::", "8.8.8.8", "example.com"]) {
    assert.equal((await api("/api/remote/settings", { enabled: true, host, port, pairingPort }, "PUT")).status, 400, host);
  }
  assert.equal((await api("/api/remote/settings", { enabled: true, host: "127.0.0.1", port, pairingPort }, "PUT")).status, 200);
  await until(() => tcpOpen(port), "the remote listener");

  // The pairing listener: only while an invitation is open; five wrong codes end it.
  assert.equal(await tcpOpen(pairingPort), false, "pairing listener without an invitation");
  const first = (await api("/api/remote/invitations", { minutes: 5 })).json();
  await until(() => tcpOpen(pairingPort), "the pairing listener");
  const wrong = encodeInvitation({ ...decodeInvitation(first.invitation), code: "A".repeat(22) });
  for (let i = 0; i < 5; i += 1) {
    const identity = new RunnerIdentity(mkdtempSync(join(runnerDir, "wrong-")));
    await assert.rejects(pairRunner(identity, { invitation: wrong, name: "Intruder", software: "probe", onVerification: () => undefined }), PairingError);
  }
  await until(async () => (await view()).invitations.find((i: any) => i.id === first.id)?.state === "void", "the invitation to end");
  await until(async () => !(await tcpOpen(pairingPort)), "the pairing listener to close");

  // A real pairing: the admin compares the verification code and confirms.
  const { id, invitation } = (await api("/api/remote/invitations", { minutes: 5 })).json();
  assert.ok(!JSON.stringify(await view()).includes(decodeInvitation(invitation).code), "the code is not kept or shown");
  const identity = new RunnerIdentity(join(runnerDir, "pc"));
  let runnerCode = "";
  const pairing = pairRunner(identity, { invitation, name: "Build box", software: "probe", onVerification: (code) => (runnerCode = code) });
  let pending: any;
  await until(async () => Boolean((pending = (await view()).invitations.find((i: any) => i.id === id)?.pending)), "the pairing request");
  assert.equal(pending.verification.replace(/\D/g, ""), runnerCode.replace(/\D/g, ""));
  const { deviceId } = (await api(`/api/remote/invitations/${id}/confirm`, {})).json();
  await pairing;
  assert.equal((await api(`/api/remote/invitations/${id}/confirm`, {})).status >= 400, true, "an invitation is single use");
  const device = { key: readFileSync(join(runnerDir, "pc", "device.key"), "utf8"), cert: readFileSync(join(runnerDir, "pc", "device.crt"), "utf8") };

  // The paired device gets the orchestrator's hello; its frames are checked.
  const ok = await probe(port, device, (socket) => socket.write(frame(runnerHello())));
  assert.equal(ok.frames[0]?.role, "orchestrator");
  assert.equal(ok.frames[1]?.type, "welcome", JSON.stringify(ok.frames));
  const version = await probe(port, device, (socket) => socket.write(frame(runnerHello({ protocol: { major: PROTOCOL_VERSION.major + 1, minor: 0 } }))));
  assert.deepEqual([version.frames[1]?.type, version.frames[1]?.reason, version.frames[1]?.update], ["refuse", "version", "orchestrator"]);
  const unknown = await probe(port, device, (socket) => socket.write(frame(runnerHello({ admin: true }))));
  assert.deepEqual([unknown.frames[1]?.type, unknown.frames[1]?.reason, unknown.closed], ["refuse", "protocol_error", true], JSON.stringify(unknown.frames));
  const oversized = await probe(port, device, (socket) => {
    const header = Buffer.alloc(4);
    header.writeUInt32BE(LIMITS.handshakeFrameBytes + 1, 0);
    socket.write(header);
  });
  assert.deepEqual([oversized.frames.length, oversized.closed], [1, true], "closed after the header, before the body");

  // The handshake: nothing but a listed device's certificate from this CA, over TLS 1.3.
  const caDir = modes(m.state).find((f) => f.path.endsWith("ca.key"))!.path;
  const caKey = readFileSync(join(m.state, caDir), "utf8");
  const { createPrivateKey, createPublicKey } = await import("node:crypto");
  const ca = { privateKey: createPrivateKey(caKey), publicKey: createPublicKey(createPrivateKey(caKey)) };
  const signed = (subject: string, issuer: typeof ca, notBefore: Date, notAfter: Date) => {
    const keys = generateKeyPair();
    return { key: pem(keys.privateKey), cert: createCertificate({ kind: "device", subject, publicKey: keys.publicKey, issuer: { name: CA_NAME, ...issuer }, notBefore, notAfter }) };
  };
  const now = Date.now();
  const listener = { key: readFileSync(join(m.state, caDir.replace(/ca\.key$/, "listener.key")), "utf8"), cert: readFileSync(join(m.state, caDir.replace(/ca\.key$/, "listener.crt")), "utf8") };
  const refused: Record<string, Seen> = {
    "no certificate": await probe(port, {}),
    "another CA": await probe(port, signed(deviceId, generateKeyPair(), new Date(now - DAY), new Date(now + DAY))),
    expired: await probe(port, signed(deviceId, ca, new Date(now - 3 * DAY), new Date(now - DAY))),
    "a device the list does not know": await probe(port, signed("d-unknown00000", ca, new Date(now - DAY), new Date(now + DAY))),
    "the listener's own certificate": await probe(port, listener),
    "TLS 1.2": await probe(port, { ...device, maxVersion: "TLSv1.2" }),
  };
  for (const [what, seen] of Object.entries(refused)) assert.deepEqual([seen.frames, seen.closed], [[], true], what);
  assert.equal((await api(`/api/remote/devices/${deviceId}/revoke`, {})).status, 200);
  const revoked = await probe(port, device);
  assert.deepEqual([revoked.frames, revoked.closed], [[], true], "revoked");

  // Audit, key files, and no secret in the server's output.
  const audit = JSON.stringify((await api("/api/remote/audit?limit=200")).json());
  for (const event of ["invitation.created", "pairing.refused", "pairing.claimed", "pairing.confirmed", "connection.refused", "device.revoked"]) assert.match(audit, new RegExp(event.replace(".", "\\.")), event);
  for (const entry of [...modes(join(m.state, "remote")), ...modes(join(runnerDir, "pc"))]) {
    assert.equal(entry.mode & 0o077, 0, `${entry.path} is ${entry.mode.toString(8)}`);
  }
  for (const secret of [decodeInvitation(invitation).code, caKey.split("\n")[1]!, device.key.split("\n")[1]!]) assert.ok(!server.output().includes(secret));
});
