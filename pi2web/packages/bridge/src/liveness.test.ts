// Pi Web's liveness contract tests (lib/session-liveness.test.mjs), for the
// registry the bridge keeps in pi's process.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SESSION_LIVENESS_REGISTRY_KEY, sessionLivenessRegistry } from "./liveness.ts";

const registry = sessionLivenessRegistry();

test("the documented global registry contract stays compatible with extensions", (t) => {
  assert.equal(SESSION_LIVENESS_REGISTRY_KEY, "@agegr/pi-web/session-liveness/v1");
  const liveness = (globalThis as Record<symbol, { version: number; register: typeof registry.register; hasActiveProvider: typeof registry.hasActiveProvider }>)[Symbol.for(SESSION_LIVENESS_REGISTRY_KEY)];
  assert.equal(liveness?.version, 1);
  t.after(liveness!.register({ name: "global-contract-provider", sessionId: "session-global-contract", isActive: () => true }));
  assert.equal(liveness!.hasActiveProvider({ sessionId: "session-global-contract" }), true);
  assert.equal(sessionLivenessRegistry(), registry, "one registry per process");
});

test("a registry an extension made first is used as it is", (t) => {
  const key = Symbol.for(SESSION_LIVENESS_REGISTRY_KEY);
  const store = globalThis as Record<symbol, unknown>;
  const current = store[key];
  const theirs = { version: 1, register: () => () => {}, hasActiveProvider: () => true };
  store[key] = theirs;
  t.after(() => (store[key] = current));
  assert.equal(sessionLivenessRegistry(), theirs);
});

test("providers match by exact session id or file", (t) => {
  t.after(registry.register({ name: "p", sessionId: "session-a", sessionFile: "/tmp/session-a.jsonl", isActive: () => true }));
  assert.equal(registry.hasActiveProvider({ sessionId: "session-a" }), true);
  assert.equal(registry.hasActiveProvider({ sessionId: "alias", sessionFile: "/tmp/session-a.jsonl" }), true);
  assert.equal(registry.hasActiveProvider({ sessionId: "session" }), false);
  assert.equal(registry.hasActiveProvider({ sessionId: "session-a-suffix" }), false);
});

test("each registration gets its own idempotent disposer", () => {
  const provider = { name: "reloadable", sessionId: "session-reload", isActive: () => true };
  const disposeOld = registry.register(provider);
  const disposeNew = registry.register(provider);
  disposeOld();
  disposeOld();
  assert.equal(registry.hasActiveProvider({ sessionId: "session-reload" }), true);
  disposeNew();
  assert.equal(registry.hasActiveProvider({ sessionId: "session-reload" }), false);
});

test("malformed registrations are refused", () => {
  assert.throws(() => registry.register({ name: "x", sessionId: "", isActive: () => true }), /sessionId must be a non-empty string/);
  assert.throws(() => registry.register({ name: "x", sessionId: "s", isActive: 1 } as never), /isActive must be a function/);
});

test("a provider that fails keeps its session until it recovers", (t) => {
  t.mock.method(console, "error", () => {});
  let failing = true;
  t.after(registry.register({ name: "broken", sessionId: "session-broken", isActive: () => { if (failing) throw Object.create(null); return false; } }));
  t.after(registry.register({ name: "malformed", sessionId: "session-malformed", isActive: () => "yes" as never }));
  assert.equal(registry.hasActiveProvider({ sessionId: "session-broken" }), true);
  assert.equal(registry.hasActiveProvider({ sessionId: "session-malformed" }), true);
  failing = false;
  assert.equal(registry.hasActiveProvider({ sessionId: "session-broken" }), false);
});
