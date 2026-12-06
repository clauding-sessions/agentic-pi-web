import assert from "node:assert/strict";
import { test } from "node:test";
import type { z } from "zod";
import {
  CHANNELS,
  ChannelOpenSchema,
  LIMITS,
  METHODS,
  OrchestratorHelloSchema,
  PROTOCOL_VERSION,
  RefuseSchema,
  RunnerHelloSchema,
  WelcomeSchema,
  isNumbered,
  methodAvailable,
  parseMessage,
  parseParams,
  parseResult,
  type RunnerStatus,
} from "./index.ts";

const status: RunnerStatus = {
  software: "0.1.0",
  pi: "1.3.0",
  platform: "linux",
  folders: ["/home/ada/code"],
  sessions: [{ sessionId: "0b0c3f9e-1d2a-4c55-9a0b-7f1e2d3c4b5a", cwd: "/home/ada/code/app", state: "running", sent: 42 }],
};

const MODEL = {
  id: "mock-1",
  name: "Mock 1",
  reasoning: true,
  thinkingLevelMap: { xhigh: "xhigh", minimal: null },
  input: ["text", "image"],
  cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  contextWindow: 200_000,
  maxTokens: 64_000,
};

const common = {
  ping: { type: "ping", nonce: "n1" },
  pong: { type: "pong", nonce: "n1" },
  bye: { type: "bye", reason: "pause", message: "Paused on the remote PC." },
  ack: { type: "ack", seq: 7 },
};

/** One valid example of every message, per channel and direction. */
const SAMPLES: Record<string, { schema: z.ZodType; samples: Record<string, unknown> }> = {
  "control → runner": {
    schema: CHANNELS.control.toRunner,
    samples: {
      request: { type: "request", id: "r-1", method: "session.start", params: { cwd: "/home/ada/code" } },
      ping: common.ping,
      pong: common.pong,
      bye: { type: "bye", reason: "revoked" },
    },
  },
  "control → orchestrator": {
    schema: CHANNELS.control.toOrchestrator,
    samples: {
      response: { type: "response", id: "r-1", ok: true, result: { sessionId: "s1" } },
      status: { type: "status", status },
      ping: common.ping,
      pong: common.pong,
      bye: common.bye,
    },
  },
  "session → runner": {
    schema: CHANNELS.session.toRunner,
    samples: {
      rpc: { type: "rpc", seq: 1, frame: { type: "prompt", id: "c1", message: "hi" } },
      ack: common.ack,
      ping: common.ping,
      pong: common.pong,
      bye: common.bye,
    },
  },
  "session → orchestrator": {
    schema: CHANNELS.session.toOrchestrator,
    samples: {
      rpc: { type: "rpc", seq: 1, frame: { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "a" } } },
      dropped: { type: "dropped", seq: 2, bytes: 70_000_000 },
      exit: { type: "exit", seq: 3, code: null, signal: "SIGTERM" },
      resync: { type: "resync", next: 100 },
      ack: common.ack,
      ping: common.ping,
      pong: common.pong,
      bye: common.bye,
    },
  },
  "model → orchestrator": {
    schema: CHANNELS.model.toOrchestrator,
    samples: {
      call: {
        type: "call",
        provider: "anthropic",
        modelId: "claude-sonnet-4-5",
        options: { reasoning: "high", maxTokens: 8000, sessionId: "0b0c3f9e-1d2a" },
        context: { messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "hi", timestamp: 1 }] },
      },
      cancel: { type: "cancel" },
      ping: common.ping,
      pong: common.pong,
      bye: common.bye,
    },
  },
  "model → runner": {
    schema: CHANNELS.model.toRunner,
    samples: {
      event: { type: "event", event: { type: "text_delta", contentIndex: 0, delta: "Hel" } },
      refused: { type: "refused", message: "This model is not offered." },
      ping: common.ping,
      pong: common.pong,
      bye: common.bye,
    },
  },
  transfer: {
    schema: CHANNELS.transfer.toRunner,
    samples: {
      chunk: { type: "chunk", seq: 1, data: Buffer.from("hello").toString("base64") },
      end: { type: "end", seq: 2, size: 5, sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824" },
      abort: { type: "abort", message: "Disk full." },
      ack: common.ack,
      ping: common.ping,
      pong: common.pong,
      bye: common.bye,
    },
  },
};

type Member = { options?: Member[]; shape?: { type: { value: string } } };

/** The `type` of every member of a union, nested unions included (a response is a union on `ok`). */
function memberTypes(schema: z.ZodType): string[] {
  const walk = (member: Member): string[] => (member.options ? member.options.flatMap(walk) : [member.shape!.type.value]);
  return [...new Set(walk(schema as unknown as Member))].sort();
}

for (const [name, { schema, samples }] of Object.entries(SAMPLES)) {
  test(`${name}: every message has a sample, and every sample parses`, () => {
    assert.deepEqual(Object.keys(samples).sort(), memberTypes(schema));
    for (const [type, sample] of Object.entries(samples)) {
      const parsed = parseMessage(schema, JSON.stringify(sample));
      assert.ok(parsed.ok, `${type}: ${parsed.ok ? "" : parsed.message}`);
    }
  });

  test(`${name}: an unknown field, a missing field or an unknown type is refused`, () => {
    for (const [type, sample] of Object.entries(samples)) {
      assert.ok(!parseMessage(schema, JSON.stringify({ ...(sample as object), extra: 1 })).ok, type);
      const keys = Object.keys(sample as object).filter((k) => k !== "type" && k !== "message");
      for (const key of keys) {
        const { [key]: _gone, ...rest } = sample as Record<string, unknown>;
        assert.ok(!parseMessage(schema, JSON.stringify(rest)).ok, `${type} without ${key}`);
      }
    }
    assert.ok(!parseMessage(schema, JSON.stringify({ type: "nope" })).ok);
    assert.ok(!parseMessage(schema, "{").ok);
    assert.ok(!parseMessage(schema, JSON.stringify([common.ping])).ok);
  });
}

test("a message names its type in the error, never the input", () => {
  const parsed = parseMessage(CHANNELS.session.toRunner, JSON.stringify({ type: "rpc", seq: 0, frame: { type: "prompt" } }));
  assert.deepEqual(parsed, { ok: false, message: "Invalid rpc frame." });
  const odd = parseMessage(CHANNELS.session.toRunner, JSON.stringify({ type: "<script>" }));
  assert.deepEqual(odd, { ok: false, message: "Invalid frame." });
});

test("__proto__ in a frame is an unknown field, not a prototype", () => {
  const parsed = parseMessage(CHANNELS.control.toRunner, '{"type":"ping","nonce":"a","__proto__":{"polluted":true}}');
  assert.ok(!parsed.ok);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test("directions are kept apart: a runner cannot send requests, the orchestrator cannot send status or exit", () => {
  assert.ok(!parseMessage(CHANNELS.control.toOrchestrator, JSON.stringify(SAMPLES["control → runner"]!.samples.request)).ok);
  assert.ok(!parseMessage(CHANNELS.control.toRunner, JSON.stringify({ type: "status", status })).ok);
  for (const type of ["dropped", "exit", "resync"]) {
    assert.ok(!parseMessage(CHANNELS.session.toRunner, JSON.stringify(SAMPLES["session → orchestrator"]!.samples[type])).ok, type);
  }
});

test("rpc frames pass pi's fields through untouched, but need a type", () => {
  const frame = { type: "extension_ui_response", id: "u1", value: "yes", future: { nested: [1, 2] } };
  const parsed = parseMessage(CHANNELS.session.toRunner, JSON.stringify({ type: "rpc", seq: 5, frame }));
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.message, { type: "rpc", seq: 5, frame });
  for (const bad of [{}, { type: "" }, { type: 3 }, { type: "x".repeat(65) }, "prompt"]) {
    assert.ok(!parseMessage(CHANNELS.session.toRunner, JSON.stringify({ type: "rpc", seq: 5, frame: bad })).ok, JSON.stringify(bad));
  }
});

test("sequence numbers are positive safe integers", () => {
  for (const seq of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1"]) {
    assert.ok(!parseMessage(CHANNELS.session.toRunner, JSON.stringify({ type: "ack", seq })).ok, String(seq));
  }
  assert.ok(parseMessage(CHANNELS.session.toRunner, JSON.stringify({ type: "ack", seq: Number.MAX_SAFE_INTEGER })).ok);
});

test("only numbered session frames are replayed", () => {
  const types = Object.values(SAMPLES["session → orchestrator"]!.samples)
    .map((s) => parseMessage(CHANNELS.session.toOrchestrator, JSON.stringify(s)))
    .flatMap((p) => (p.ok && isNumbered(p.message) ? [p.message.type] : []));
  assert.deepEqual(types, ["rpc", "dropped", "exit"]);
});

test("ids and paths: no path in a session id, absolute remote paths only", () => {
  const start = (params: unknown) => parseParams({ type: "request", id: "r", method: "session.start", params });
  assert.ok(start({ cwd: "/srv/app", sessionId: "abc-1.2_3", provider: "anthropic", modelId: "m", thinkingLevel: "high", toolNames: [] }).ok);
  for (const params of [
    { cwd: "relative/dir" },
    { cwd: "/a\0b" },
    { cwd: `/${"a".repeat(LIMITS.pathChars)}` },
    { cwd: "/srv", sessionId: "../x" },
    { cwd: "/srv", sessionId: "a/b" },
    { cwd: "/srv", thinkingLevel: "ultra" },
    { cwd: "/srv", toolNames: ["bash; rm"] },
    { cwd: "/srv", toolNames: Array.from({ length: LIMITS.toolNames + 1 }, (_, i) => `t${i}`) },
  ]) {
    assert.deepEqual(start(params), { ok: false, code: "invalid_params", message: "Invalid parameters for session.start." }, JSON.stringify(params).slice(0, 80));
  }
});

test("request ids and nonces are short tokens", () => {
  for (const id of ["", "a b", "x".repeat(65), "ü"]) {
    assert.ok(!parseMessage(CHANNELS.control.toRunner, JSON.stringify({ type: "request", id, method: "status.get", params: {} })).ok, id);
    assert.ok(!parseMessage(CHANNELS.control.toRunner, JSON.stringify({ type: "ping", nonce: id })).ok, id);
  }
});

const CERT = "-----BEGIN CERTIFICATE-----\nMIIBAA==\n-----END CERTIFICATE-----\n";

test("methods added after 1.0 are sent only when the negotiated minor has them", () => {
  assert.equal(methodAvailable("status.get", 0), true);
  assert.equal(methodAvailable("device.key", 0), false);
  assert.equal(methodAvailable("device.key", 1), true);
  assert.equal(methodAvailable("listener.pins", PROTOCOL_VERSION.minor), true);
  assert.equal(methodAvailable("maintenance.run", 3), false);
  assert.equal(methodAvailable("maintenance.pi", 4), true);
  assert.equal(methodAvailable("session.title", 4), false);
  assert.equal(methodAvailable("session.title", 5), true);
});

test("maintenance.pi takes pi's package sources, never an option, a relative path or a second line", () => {
  const ok = (params: unknown) => parseParams({ type: "request", id: "r", method: "maintenance.pi", params }).ok;
  for (const source of ["npm:@foo/bar", "git:github.com/a/b@v1", "https://github.com/a/b", "ssh://git@host/a/b", "git@github.com:a/b", "/opt/ext"]) {
    assert.ok(ok({ command: "install", source }), source);
  }
  for (const source of ["-l", "--approve", "./ext", "ext", "~/ext", "npm:a\nnpm:b", " npm:a", "npm:a\0"]) {
    assert.equal(ok({ command: "install", source }), false, source);
  }
  assert.ok(ok({ command: "list" }));
  assert.ok(ok({ command: "update" }));
  assert.ok(ok({ command: "update", source: "npm:@foo/bar" }));
  assert.equal(ok({ command: "list", source: "npm:@foo/bar" }), false);
  assert.equal(ok({ command: "remove" }), false);
});

test("every method checks its parameters and its result", () => {
  const cases: Record<keyof typeof METHODS, { params: unknown; result: unknown; badParams: unknown; badResult: unknown }> = {
    "status.get": { params: {}, result: status, badParams: { verbose: true }, badResult: { ...status, platform: "win32" } },
    "session.start": {
      params: { cwd: "/srv", models: { providers: [{ id: "mock", models: [MODEL] }] } },
      result: { sessionId: "s1" },
      badParams: { cwd: "/srv", models: { providers: [{ id: "mock", models: [{ ...MODEL, apiKey: "sk-1" }] }] } },
      badResult: { sessionId: "../s" },
    },
    "session.stop": { params: { sessionId: "s1" }, result: {}, badParams: { sessionId: 1 }, badResult: { stopped: true } },
    "device.key": { params: {}, result: { publicKey: "A".repeat(59), proof: "B".repeat(86) }, badParams: { force: true }, badResult: { publicKey: "A".repeat(59), proof: "short" } },
    "device.certificate": { params: { certificate: CERT }, result: {}, badParams: { certificate: "-----BEGIN PRIVATE KEY-----\nAA\n-----END PRIVATE KEY-----\n" }, badResult: { ok: 1 } },
    "listener.pins": { params: { pins: ["p".repeat(43)] }, result: {}, badParams: { pins: ["a", "b", "c"].map((c) => c.repeat(43)) }, badResult: { pins: [] } },
    "sessions.list": {
      params: {},
      result: { sessions: [{ sessionId: "s1", cwd: "/srv/app", created: "2026-12-05T10:00:00.000Z", modified: "2026-12-05T10:01:00.000Z", messageCount: 2, firstMessage: "Fix it" }], truncated: false },
      badParams: { all: true },
      badResult: { sessions: [{ sessionId: "s1", cwd: "srv/app", created: "x", modified: "x", messageCount: 0, firstMessage: "" }], truncated: false },
    },
    "session.read": { params: { sessionId: "s1", offset: 0 }, result: { data: "eyJ0eXBlIjoic2Vzc2lvbiJ9", size: 18, eof: true }, badParams: { sessionId: "../s", offset: 0 }, badResult: { data: "not base64!", size: 1, eof: true } },
    "files.list": {
      params: { path: "/srv/app", hidden: false },
      result: { entries: [{ name: "src", isDir: true, size: 0, modified: "2026-12-05T10:00:00.000Z" }], truncated: false },
      badParams: { path: "/srv/app" },
      badResult: { entries: [{ name: "../etc", isDir: true, size: 0, modified: "x" }], truncated: false },
    },
    "files.text": {
      params: { path: "/srv/app/a.ts", offset: 0 },
      result: { content: "x", nextOffset: 1, truncated: false, binary: false, size: 1, mtime: "2026-12-05T10:00:00.000Z" },
      badParams: { path: "a.ts", offset: 0 },
      badResult: { content: "x", nextOffset: -1, truncated: false, binary: false, size: 1, mtime: "x" },
    },
    "files.bytes": { params: { path: "/srv/app/a.png", offset: 0 }, result: { data: "iVBORw==", size: 4, mtime: "x", eof: true }, badParams: { path: "/srv/app/a.png", offset: -1 }, badResult: { data: "iVBORw==", size: 4, eof: true } },
    "git.status": {
      params: { cwd: "/srv/app" },
      result: { isGitRepository: true, repositoryRoot: "/srv/app", files: [{ filePath: "/srv/app/a.ts", status: "modified", code: "M", indexStatus: " ", worktreeStatus: "M" }], additions: 1, deletions: 0 },
      badParams: { cwd: "/srv/app", all: true },
      badResult: { isGitRepository: true, repositoryRoot: null, files: [{ filePath: "a.ts", status: "modified", code: "M", indexStatus: " ", worktreeStatus: "M" }], additions: 1, deletions: 0 },
    },
    "git.diff": { params: { cwd: "/srv/app", path: "/srv/app/a.ts" }, result: { supported: true, status: "modified", patch: "@@" }, badParams: { cwd: "/srv/app" }, badResult: { supported: true, status: "changed" } },
    "maintenance.pi": {
      params: { command: "install", source: "npm:@foo/bar@1.2.0" },
      result: { exitCode: 0, output: "Installed npm:@foo/bar@1.2.0", truncated: false },
      badParams: { command: "install", source: "--global" },
      badResult: { exitCode: 0, output: "x", truncated: false, extra: 1 },
    },
    "maintenance.run": {
      params: { script: "update-runner", version: "0.4.1+ab12cd34", sha256: "a".repeat(64), size: 1024, transferId: "t-1" },
      result: { exitCode: 0, output: "Staged 0.4.1", truncated: false, restart: true },
      badParams: { script: "install-runner", version: "0.4.1", sha256: "a".repeat(64), size: 1024, transferId: "t-1" },
      badResult: { exitCode: 0, output: "x", truncated: false },
    },
    "session.title": {
      params: { sessionId: "s1", message: "Fix the login form" },
      result: { title: "Fix the login form" },
      badParams: { sessionId: "s1", message: "" },
      badResult: { title: "" },
    },
    "session.tools.get": {
      params: { sessionId: "s1" },
      result: { tools: [{ name: "bash", description: "Runs a command", active: true }] },
      badParams: { sessionId: "s1", extra: true },
      badResult: { tools: [{ name: "bad name", description: "", active: true }] },
    },
    "session.tools.set": {
      params: { sessionId: "s1", toolNames: ["read", "grep"] },
      result: {},
      badParams: { sessionId: "s1", toolNames: ["--all"].map((n) => `${n} `) },
      badResult: { ok: true },
    },
    "session.sandbox.get": {
      params: { sessionId: "s1" },
      result: { enabled: true, network: false, state: "on" },
      badParams: {},
      badResult: { enabled: true, network: false, state: "on", folders: [] },
    },
    "session.sandbox.set": {
      params: { sessionId: "s1", enabled: false, network: true },
      result: { enabled: false, network: true, state: "off" },
      badParams: { sessionId: "s1", enabled: true, network: true, folders: [{ path: "/", access: "write" }] },
      badResult: { enabled: false, network: true, state: "maybe" },
    },
    "session.copy": {
      params: { sessionId: "s1", position: "before", entryId: "a1b2c3d4" },
      result: { sessionId: "s2", text: "Fix it" },
      badParams: { sessionId: "s1", position: "before", entryId: null },
      badResult: { sessionId: "s2", file: "/home/pc/.pi/agent/sessions/x.jsonl" },
    },
    "session.action.prepare": {
      params: { sessionId: "s1", action: { action: "navigate_tree", targetId: "a1b2c3d4", summarize: true } },
      result: { token: "0123456789abcdef0123456789abcdef" },
      badParams: { sessionId: "s1", action: { action: "fork", targetId: "a1b2c3d4" } },
      badResult: { token: "short" },
    },
    "session.action.outcome": {
      params: { sessionId: "s1", token: "0123456789abcdef0123456789abcdef" },
      result: { status: "done", result: { cancelled: false } },
      badParams: { sessionId: "s1", token: "../x" },
      badResult: { status: "failed", message: "x".repeat(301) },
    },
    "files.mkdir": { params: { parent: "/home/u/p", name: "docs" }, result: { path: "/home/u/p/docs" }, badParams: { parent: "/home/u/p", name: "../x" }, badResult: { path: "docs" } },
    "files.move": {
      params: { path: "/home/u/p/a.txt", destination: "/home/u/p/docs", name: "b.txt" },
      result: { path: "/home/u/p/docs/b.txt" },
      badParams: { path: "/home/u/p/a.txt", destination: "docs", name: "b.txt" },
      badResult: {},
    },
    "files.delete": { params: { path: "/home/u/p/a.txt" }, result: {}, badParams: { path: "a.txt" }, badResult: { deleted: true } },
    "files.uploadCheck": {
      params: { folder: "/home/u/p", paths: ["a.txt", "dir/b.txt"] },
      result: { conflicts: ["a.txt"], nonReplaceable: [] },
      badParams: { folder: "/home/u/p", paths: ["/etc/passwd"] },
      badResult: { conflicts: ["a.txt"] },
    },
    "files.upload": {
      params: { folder: "/home/u/p", path: "a.txt", uploadId: "u-12345678", offset: 0, data: "aGk=", last: true, replace: false },
      result: {},
      badParams: { folder: "/home/u/p", path: "a.txt", uploadId: "u", offset: 0, data: "aGk=", last: true, replace: false },
      badResult: { path: "/home/u/p/a.txt" },
    },
    "files.index": { params: { cwd: "/home/u/p" }, result: { files: ["a.txt", "src/b.ts"], truncated: false }, badParams: { cwd: "p" }, badResult: { files: "a.txt", truncated: false } },
    "worktree.list": {
      params: { cwd: "/home/u/p" },
      result: { isGit: true, mainPath: "/home/u/p", currentPath: "/home/u/p", worktrees: [{ path: "/home/u/p", branch: "main", isMain: true }] },
      badParams: {},
      badResult: { isGit: true, mainPath: "p", currentPath: null, worktrees: [] },
    },
    "worktree.add": { params: { cwd: "/home/u/p", branch: "feature" }, result: { path: "/home/u/p-worktrees/feature", branch: "feature" }, badParams: { cwd: "/home/u/p", branch: " " }, badResult: { path: "feature" } },
    "worktree.remove": { params: { cwd: "/home/u/p", path: "/home/u/p-worktrees/feature", force: false }, result: {}, badParams: { cwd: "/home/u/p", path: "/x" }, badResult: { ok: 1 } },
    "sessions.search": {
      params: { query: "deploy" },
      result: { results: [{ sessionId: "s1", entryId: "a1b2", blockIndex: 0, before: "the ", match: "deploy", after: " step" }], truncated: false },
      badParams: { query: " " },
      badResult: { results: [{ sessionId: "s1", blockIndex: 0, before: "", match: "x".repeat(401), after: "" }], truncated: false },
    },
    "models.list": {
      params: {},
      result: { offer: { providers: [] }, settings: { defaultProvider: "anthropic", defaultModel: "m1", enabledModels: ["anthropic/*"] } },
      badParams: { cwd: "/" },
      badResult: { offer: { providers: [] }, settings: { apiKey: "secret" } },
    },
  };
  assert.deepEqual(Object.keys(cases).sort(), Object.keys(METHODS).sort());
  for (const [method, c] of Object.entries(cases) as [keyof typeof METHODS, (typeof cases)[keyof typeof METHODS]][]) {
    assert.ok(parseParams({ type: "request", id: "r", method, params: c.params }).ok, method);
    assert.equal(parseParams({ type: "request", id: "r", method, params: c.badParams }).ok, false, method);
    assert.ok(parseResult(method, c.result).ok, method);
    assert.deepEqual(parseResult(method, c.badResult), { ok: false, message: `Invalid result for ${method}.` });
  }
});

test("an unknown method is unsupported, not a protocol error, so minor versions can add methods", () => {
  const request = parseMessage(CHANNELS.control.toRunner, JSON.stringify({ type: "request", id: "r", method: "terminal.open", params: { cwd: "/" } }));
  assert.ok(request.ok && request.message.type === "request");
  assert.deepEqual(parseParams(request.message), { ok: false, code: "unsupported_method", message: "Unknown method terminal.open." });
  assert.equal(parseParams({ type: "request", id: "r", method: "constructor", params: {} }).ok, false);
  assert.ok(!parseMessage(CHANNELS.control.toRunner, JSON.stringify({ type: "request", id: "r", method: "Bad Method", params: {} })).ok);
});

test("error responses carry a known code and a short text", () => {
  const ok = { type: "response", id: "r", ok: false, error: { code: "not_allowed", message: "Folder not allowed." } };
  assert.ok(parseMessage(CHANNELS.control.toOrchestrator, JSON.stringify(ok)).ok);
  for (const error of [{ code: "boom", message: "x" }, { code: "failed", message: "x".repeat(LIMITS.messageChars + 1) }, { code: "failed" }]) {
    assert.ok(!parseMessage(CHANNELS.control.toOrchestrator, JSON.stringify({ ...ok, error })).ok);
  }
  assert.ok(!parseMessage(CHANNELS.control.toOrchestrator, JSON.stringify({ ...ok, ok: true })).ok, "a success with an error");
  assert.ok(!parseMessage(CHANNELS.control.toOrchestrator, JSON.stringify({ type: "response", id: "r", ok: true })).ok, "a success without result");
});

test("runner status is bounded", () => {
  const many = Array.from({ length: LIMITS.sessions + 1 }, (_, i) => ({ ...status.sessions[0]!, sessionId: `s${i}` }));
  assert.ok(!parseResult("status.get", { ...status, sessions: many }).ok);
  assert.ok(!parseResult("status.get", { ...status, folders: Array(LIMITS.folders + 1).fill("/a") }).ok);
  assert.ok(!parseResult("status.get", { ...status, sessions: [{ ...status.sessions[0]!, state: "lost" }] }).ok);
});

test("transfer chunks: strict base64 within the chunk limit; sha256 in lower-case hex", () => {
  const chunk = (data: string) => parseMessage(CHANNELS.transfer.toRunner, JSON.stringify({ type: "chunk", seq: 1, data }));
  assert.ok(chunk(Buffer.alloc(LIMITS.transferChunkBytes).toString("base64")).ok);
  assert.ok(!chunk(Buffer.alloc(LIMITS.transferChunkBytes + 3).toString("base64")).ok);
  assert.ok(!chunk("not base64!").ok);
  assert.ok(!chunk("").ok);
  const end = (sha256: string) => parseMessage(CHANNELS.transfer.toRunner, JSON.stringify({ type: "end", seq: 2, size: 1, sha256 }));
  assert.ok(!end("A".repeat(64)).ok);
  assert.ok(!end("a".repeat(63)).ok);
});

test("a full chunk frame fits the transfer frame limit", () => {
  const frame = JSON.stringify({ type: "chunk", seq: Number.MAX_SAFE_INTEGER, data: Buffer.alloc(LIMITS.transferChunkBytes).toString("base64") });
  assert.ok(Buffer.byteLength(frame) <= LIMITS.transferFrameBytes);
});

test("handshake frames: hellos, channel kinds, welcome, refuse", () => {
  const protocol = { major: 1, minor: 0 };
  assert.ok(OrchestratorHelloSchema.safeParse({ type: "hello", role: "orchestrator", protocol, software: "0.1.0" }).success);
  const runner = { type: "hello", role: "runner", protocol, software: "0.1.0", pi: null };
  for (const channel of [{ kind: "control" }, { kind: "session", sessionId: "s1", received: 0 }, { kind: "transfer", transferId: "t1" }, { kind: "model", callId: "m1" }]) {
    assert.ok(RunnerHelloSchema.safeParse({ ...runner, channel }).success, channel.kind);
  }
  for (const channel of [{ kind: "session", sessionId: "s1" }, { kind: "control", sessionId: "s1" }, { kind: "shell" }, { kind: "transfer", transferId: "../t" }, { kind: "model" }]) {
    assert.ok(!ChannelOpenSchema.safeParse(channel).success, JSON.stringify(channel));
  }
  assert.ok(!RunnerHelloSchema.safeParse({ ...runner, role: "orchestrator", channel: { kind: "control" } }).success);
  assert.ok(WelcomeSchema.safeParse({ type: "welcome", kind: "session", minor: 0, received: 9 }).success);
  assert.ok(!WelcomeSchema.safeParse({ type: "welcome", kind: "session", minor: 0 }).success);
  assert.ok(!WelcomeSchema.safeParse({ type: "welcome", kind: "control", minor: 0, received: 9 }).success);
  assert.ok(RefuseSchema.safeParse({ type: "refuse", reason: "busy", message: "Already connected." }).success);
  assert.ok(!RefuseSchema.safeParse({ type: "refuse", reason: "busy" }).success);
  assert.ok(!RefuseSchema.safeParse({ type: "refuse", reason: "version", message: "x", update: "both" }).success);
});

test("model events: every kind of pi-ai's stream, without partial", () => {
  const message = { role: "assistant", content: [], api: "anthropic-messages", provider: "anthropic", model: "claude", usage: {}, stopReason: "pending", timestamp: 1 };
  const events = [
    { type: "start", message },
    { type: "text_start", contentIndex: 0 },
    { type: "thinking_delta", contentIndex: 1, delta: "hm" },
    { type: "thinking_end", contentIndex: 1, signature: "sig" },
    { type: "toolcall_start", contentIndex: 2, id: "call_1", name: "read" },
    { type: "toolcall_delta", contentIndex: 2, delta: "{\"pa" },
    { type: "toolcall_end", contentIndex: 2, toolCall: { type: "toolCall", id: "call_1", name: "read", arguments: { path: "a" } } },
    { type: "done", reason: "toolUse", message: { ...message, stopReason: "toolUse" } },
    { type: "error", reason: "aborted", message: { ...message, stopReason: "aborted", errorMessage: "Stopped." } },
  ];
  for (const event of events) assert.ok(parseMessage(CHANNELS.model.toRunner, JSON.stringify({ type: "event", event })).ok, event.type);
  for (const event of [
    { type: "text_delta", contentIndex: 0, delta: "a", partial: message },
    { type: "done", reason: "error", message },
    { type: "start", message: { role: "user" } },
    { type: "text_start", contentIndex: -1 },
  ]) {
    assert.ok(!parseMessage(CHANNELS.model.toRunner, JSON.stringify({ type: "event", event })).ok, JSON.stringify(event));
  }
});

test("a model call carries provider-neutral options only: no key, header, URL or environment", () => {
  const call = { type: "call", provider: "anthropic", modelId: "claude", context: { messages: [] } };
  assert.ok(parseMessage(CHANNELS.model.toOrchestrator, JSON.stringify({ ...call, options: {} })).ok);
  for (const options of [{ apiKey: "sk" }, { headers: { authorization: "x" } }, { baseUrl: "http://evil" }, { env: { A: "1" } }, { reasoning: "off" }, { temperature: 9 }]) {
    assert.ok(!parseMessage(CHANNELS.model.toOrchestrator, JSON.stringify({ ...call, options })).ok, JSON.stringify(options));
  }
  for (const bad of [{ provider: "../x" }, { modelId: "" }, { context: { messages: [{ role: "developer" }] } }, { context: { messages: [], tools: [] } }]) {
    assert.ok(!parseMessage(CHANNELS.model.toOrchestrator, JSON.stringify({ ...call, options: {}, ...bad })).ok, JSON.stringify(bad));
  }
});

test("a model offer is bounded and names each provider once", () => {
  const start = (models: unknown) => parseParams({ type: "request", id: "r", method: "session.start", params: { cwd: "/srv", models } });
  assert.ok(start({ providers: [] }).ok);
  assert.ok(!start({ providers: [{ id: "a", models: [MODEL] }, { id: "a", models: [MODEL] }] }).ok);
  assert.ok(!start({ providers: [{ id: "a", models: [] }] }).ok);
  assert.ok(!start({ providers: [{ id: "a", models: Array.from({ length: LIMITS.offeredModels + 1 }, () => MODEL) }] }).ok);
  assert.ok(!start({ providers: [{ id: "a", models: [{ ...MODEL, baseUrl: "https://api.example" }] }] }).ok);
  assert.ok(!start({ providers: [{ id: "a", models: [{ ...MODEL, headers: { "x-api-key": "k" } }] }] }).ok);
});
