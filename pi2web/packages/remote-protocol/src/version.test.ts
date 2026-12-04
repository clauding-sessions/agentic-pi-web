import assert from "node:assert/strict";
import { test } from "node:test";
import { PROTOCOL_VERSION, checkPeerVersion, readOrchestratorHello, readRunnerHello, readWelcome } from "./index.ts";

const orchestratorHello = (protocol: unknown, extra: object = {}) =>
  JSON.stringify({ type: "hello", role: "orchestrator", protocol, software: "0.1.0", ...extra });
const runnerHello = (protocol: unknown, extra: object = {}) =>
  JSON.stringify({ type: "hello", role: "runner", protocol, software: "0.1.0", pi: "1.3.0", channel: { kind: "control" }, ...extra });

test("same major: accepted with the lower minor", () => {
  assert.deepEqual(checkPeerVersion("runner", { major: 1, minor: 4 }, { major: 1, minor: 2 }), { ok: true, minor: 2 });
  assert.deepEqual(checkPeerVersion("orchestrator", { major: 1, minor: 0 }, { major: 1, minor: 3 }), { ok: true, minor: 0 });
});

test("another major is refused with a message that names the side to update", () => {
  assert.deepEqual(checkPeerVersion("runner", { major: 2, minor: 0 }, { major: 1, minor: 3 }), {
    ok: false,
    update: "runner",
    message: "Protocol 2.0 of the orchestrator does not match 1.3 of this runner: update the runner.",
  });
  assert.deepEqual(checkPeerVersion("runner", { major: 0, minor: 9 }, { major: 1, minor: 0 }), {
    ok: false,
    update: "orchestrator",
    message: "Protocol 0.9 of the orchestrator does not match 1.0 of this runner: update the orchestrator.",
  });
  assert.deepEqual(checkPeerVersion("orchestrator", { major: 3, minor: 1 }, { major: 1, minor: 0 }), {
    ok: false,
    update: "orchestrator",
    message: "Protocol 3.1 of the runner does not match 1.0 of this orchestrator: update the orchestrator.",
  });
});

test("the runner refuses an orchestrator with a foreign version, even if its hello looks different", () => {
  const read = readOrchestratorHello(orchestratorHello({ major: PROTOCOL_VERSION.major + 1, minor: 0 }, { capabilities: ["x"] }));
  assert.deepEqual(read, {
    kind: "refuse",
    refuse: {
      type: "refuse",
      reason: "version",
      update: "runner",
      message: `Protocol ${PROTOCOL_VERSION.major + 1}.0 of the orchestrator does not match ${PROTOCOL_VERSION.major}.${PROTOCOL_VERSION.minor} of this runner: update the runner.`,
    },
  });
});

test("the orchestrator refuses a runner with a foreign version", () => {
  const read = readRunnerHello(JSON.stringify({ type: "hello", role: "runner", protocol: { major: 0, minor: 1 }, name: "old" }));
  assert.equal(read.kind, "refuse");
  assert.ok(read.kind === "refuse" && read.refuse.reason === "version" && read.refuse.update === "runner");
  assert.match(read.kind === "refuse" ? read.refuse.message : "", /^Protocol 0\.1 of the runner does not match 1\.\d+ of this orchestrator: update the runner\.$/);
});

test("matching hellos are accepted with the negotiated minor", () => {
  const runnerSide = readOrchestratorHello(orchestratorHello({ ...PROTOCOL_VERSION, minor: PROTOCOL_VERSION.minor + 5 }));
  assert.equal(runnerSide.kind, "hello");
  assert.equal(runnerSide.kind === "hello" && runnerSide.minor, PROTOCOL_VERSION.minor);
  const orchestratorSide = readRunnerHello(runnerHello(PROTOCOL_VERSION, { channel: { kind: "session", sessionId: "s1", received: 12 } }));
  assert.ok(orchestratorSide.kind === "hello");
  assert.deepEqual(orchestratorSide.hello.channel, { kind: "session", sessionId: "s1", received: 12 });
});

test("a peer's refusal is reported as refused, not answered", () => {
  const refuse = { type: "refuse", reason: "version", message: "Protocol 1.0 of the orchestrator does not match 2.0 of this runner: update the orchestrator.", update: "orchestrator" };
  assert.deepEqual(readRunnerHello(JSON.stringify(refuse)), { kind: "refused", refuse });
  assert.deepEqual(readOrchestratorHello(JSON.stringify({ type: "refuse", reason: "busy", message: "Busy." })), {
    kind: "refused",
    refuse: { type: "refuse", reason: "busy", message: "Busy." },
  });
});

test("anything else as the first frame is a protocol error", () => {
  const cases: [string, string][] = [
    ["{", "Hello is not JSON."],
    [JSON.stringify({ type: "ping", nonce: "a" }), "Expected the orchestrator's hello."],
    [orchestratorHello(PROTOCOL_VERSION).replace('"orchestrator"', '"runner"'), "Expected the orchestrator's hello."],
    [orchestratorHello({ major: "1", minor: 0 }), "Expected the orchestrator's hello."],
    [orchestratorHello(PROTOCOL_VERSION, { extra: true }), "Invalid hello from the orchestrator."],
  ];
  for (const [text, message] of cases) {
    assert.deepEqual(readOrchestratorHello(text), { kind: "refuse", refuse: { type: "refuse", reason: "protocol_error", message } }, text);
  }
  assert.deepEqual(readRunnerHello(runnerHello(PROTOCOL_VERSION, { channel: { kind: "terminal" } })), {
    kind: "refuse",
    refuse: { type: "refuse", reason: "protocol_error", message: "Invalid hello from the runner." },
  });
});

test("the welcome must match the channel the runner opened", () => {
  const welcome = JSON.stringify({ type: "welcome", kind: "session", minor: 0, received: 3 });
  assert.deepEqual(readWelcome(welcome, "session"), { ok: true, message: { type: "welcome", kind: "session", minor: 0, received: 3 } });
  assert.deepEqual(readWelcome(welcome, "control"), { ok: false, message: "Welcome for a session channel on a control channel." });
  const refuse = { type: "refuse", reason: "unknown_session", message: "No such session." };
  assert.deepEqual(readWelcome(JSON.stringify(refuse), "session"), { ok: true, message: refuse });
  assert.equal(readWelcome(JSON.stringify({ type: "status" }), "control").ok, false);
});
