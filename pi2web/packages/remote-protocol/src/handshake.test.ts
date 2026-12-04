// The handshake over a real socket, with framing and the hello readers as the
// runner and the orchestrator will use them (plain TCP here; TLS is T12.2).
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, connect, type Socket } from "node:net";
import { test } from "node:test";
import {
  FrameDecoder,
  LIMITS,
  PROTOCOL_VERSION,
  encodeFrame,
  readOrchestratorHello,
  readRunnerHello,
  readWelcome,
  type ProtocolVersion,
  type Refuse,
  type Welcome,
} from "./index.ts";

/** Frames from a socket, one at a time. */
function frames(socket: Socket): () => Promise<string | null> {
  const decoder = new FrameDecoder(LIMITS.handshakeFrameBytes);
  const queue: string[] = [];
  const waiting: ((frame: string | null) => void)[] = [];
  socket.on("data", (chunk: Buffer) => {
    for (const frame of decoder.push(chunk)) {
      const next = waiting.shift();
      if (next) next(frame);
      else queue.push(frame);
    }
  });
  socket.on("close", () => waiting.splice(0).forEach((next) => next(null)));
  return () => {
    const frame = queue.shift();
    if (frame !== undefined) return Promise.resolve(frame);
    return socket.destroyed ? Promise.resolve(null) : new Promise((resolve) => waiting.push(resolve));
  };
}

const send = (socket: Socket, message: unknown) => socket.write(encodeFrame(message, LIMITS.handshakeFrameBytes));

async function handshake(orchestrator: ProtocolVersion, runner: ProtocolVersion) {
  let orchestratorSaw: Refuse | { minor: number } | null = null;
  const server = createServer(async (socket) => {
    const next = frames(socket);
    send(socket, { type: "hello", role: "orchestrator", protocol: orchestrator, software: "0.1.0" });
    const text = await next();
    if (text === null) return socket.destroy();
    const read = readRunnerHello(text);
    if (read.kind === "hello") {
      orchestratorSaw = { minor: read.minor };
      send(socket, { type: "welcome", kind: "control", minor: read.minor });
    } else {
      orchestratorSaw = read.refuse;
      if (read.kind === "refuse") send(socket, read.refuse);
    }
    socket.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  const socket = connect(port, "127.0.0.1");
  const next = frames(socket);
  let runnerSaw: Welcome | Refuse | null;
  const first = await next();
  const read = readOrchestratorHello(first ?? "");
  if (read.kind === "hello") {
    send(socket, { type: "hello", role: "runner", protocol: runner, software: "0.1.0", pi: "1.3.0", channel: { kind: "control" } });
    const answer = readWelcome((await next()) ?? "", "control");
    runnerSaw = answer.ok ? answer.message : null;
  } else {
    runnerSaw = read.refuse;
    if (read.kind === "refuse") send(socket, read.refuse);
  }
  socket.end();
  await once(socket, "close");
  server.close();
  await once(server, "close");
  return { runnerSaw, orchestratorSaw };
}

// Each side checks the peer's version against its own, PROTOCOL_VERSION; the
// versions below are what the other side claims on the wire.
test("same major version: the runner gets a welcome with the lower minor", async () => {
  const result = await handshake(PROTOCOL_VERSION, { major: PROTOCOL_VERSION.major, minor: PROTOCOL_VERSION.minor + 3 });
  assert.deepEqual(result.runnerSaw, { type: "welcome", kind: "control", minor: PROTOCOL_VERSION.minor });
  assert.deepEqual(result.orchestratorSaw, { minor: PROTOCOL_VERSION.minor });
});

test("a newer orchestrator: the runner refuses and both sides learn to update the runner", async () => {
  const result = await handshake({ major: PROTOCOL_VERSION.major + 1, minor: 0 }, PROTOCOL_VERSION);
  const message = `Protocol ${PROTOCOL_VERSION.major + 1}.0 of the orchestrator does not match ${PROTOCOL_VERSION.major}.${PROTOCOL_VERSION.minor} of this runner: update the runner.`;
  assert.deepEqual(result.runnerSaw, { type: "refuse", reason: "version", update: "runner", message });
  assert.deepEqual(result.orchestratorSaw, { type: "refuse", reason: "version", update: "runner", message });
});

test("an older runner reaches the orchestrator, which refuses it and names the runner", async () => {
  const result = await handshake(PROTOCOL_VERSION, { major: PROTOCOL_VERSION.major - 1, minor: 9 });
  const message = `Protocol ${PROTOCOL_VERSION.major - 1}.9 of the runner does not match ${PROTOCOL_VERSION.major}.${PROTOCOL_VERSION.minor} of this orchestrator: update the runner.`;
  assert.deepEqual(result.orchestratorSaw, { type: "refuse", reason: "version", update: "runner", message });
  assert.deepEqual(result.runnerSaw, { type: "refuse", reason: "version", update: "runner", message });
});
