import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigError, isLoopbackHost, loadConfig } from "./config.ts";

const base = { HOME: "/home/u" };

test("defaults: loopback, token auth, state under ~/.pi/pi2web", () => {
  const config = loadConfig(base);
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 31415);
  assert.equal(config.auth, "token");
  assert.equal(config.stateDir, "/home/u/.pi/pi2web");
  assert.equal(config.idleTimeoutMs, 600_000);
  assert.equal(config.maxProcesses, 20);
  assert.equal(loadConfig({ ...base, P2W_IDLE_TIMEOUT_MS: "0" }).idleTimeoutMs, 0);
});

test("a password switches to password auth", () => {
  assert.equal(loadConfig({ ...base, P2W_PASSWORD: "secret" }).auth, "password");
});

test("fails closed: no auth on a network address", () => {
  assert.throws(() => loadConfig({ ...base, P2W_HOST: "0.0.0.0", P2W_AUTH: "none" }), ConfigError);
  assert.throws(() => loadConfig({ ...base, P2W_HOST: "::", P2W_AUTH: "none" }), ConfigError);
  assert.equal(loadConfig({ ...base, P2W_AUTH: "none" }).auth, "none");
});

test("fails closed: short password on a network address", () => {
  assert.throws(() => loadConfig({ ...base, P2W_HOST: "0.0.0.0", P2W_PASSWORD: "short" }), /at least 12/);
  assert.equal(loadConfig({ ...base, P2W_HOST: "0.0.0.0", P2W_PASSWORD: "long-enough-pw" }).auth, "password");
  assert.equal(loadConfig({ ...base, P2W_HOST: "0.0.0.0" }).auth, "token");
});

test("rejects contradictory or invalid settings", () => {
  assert.throws(() => loadConfig({ ...base, P2W_AUTH: "password" }), /needs P2W_PASSWORD/);
  assert.throws(() => loadConfig({ ...base, P2W_AUTH: "none", P2W_PASSWORD: "x" }), /remove one/);
  assert.throws(() => loadConfig({ ...base, P2W_PORT: "70000" }), /P2W_PORT/);
  assert.throws(() => loadConfig({ ...base, P2W_AUTH: "open" }), /P2W_AUTH/);
  assert.throws(() => loadConfig({ ...base, P2W_STATE_DIR: "rel/dir" }), /absolute/);
  assert.throws(() => loadConfig({ ...base, P2W_FRAME_ANCESTORS: "a; script-src *" }), /invalid source/);
});

test("parses host lists", () => {
  const config = loadConfig({ ...base, P2W_ALLOWED_HOSTS: " a.example , ,b.example", P2W_FRAME_ANCESTORS: "https://p.example" });
  assert.deepEqual(config.allowedHosts, ["a.example", "b.example"]);
  assert.deepEqual(config.frameAncestors, ["https://p.example"]);
});

test("recognizes loopback hosts", () => {
  for (const h of ["127.0.0.1", "127.1.2.3", "::1", "[::1]", "localhost", "app.localhost"]) assert.ok(isLoopbackHost(h), h);
  for (const h of ["0.0.0.0", "::", "192.168.1.2", "example.com", "localhost.example.com"]) assert.ok(!isLoopbackHost(h), h);
});

test("the public listener: loopback on the admin port's next one by default, off, its own host, never the admin port", () => {
  assert.deepEqual(loadConfig(base).publicListener, { host: "127.0.0.1", port: 31416 });
  assert.deepEqual(loadConfig({ ...base, P2W_PORT: "8000" }).publicListener, { host: "127.0.0.1", port: 8001 }, "P2W_PORT + 1 (T9.4/1)");
  assert.deepEqual(loadConfig({ ...base, P2W_PORT: "0" }).publicListener, { host: "127.0.0.1", port: 0 });
  assert.throws(() => loadConfig({ ...base, P2W_PORT: "65535" }), /last port/);
  assert.equal(loadConfig({ ...base, P2W_PUBLIC_PORT: "off" }).publicListener, undefined);
  assert.deepEqual(loadConfig({ ...base, P2W_PUBLIC_HOST: "0.0.0.0", P2W_PUBLIC_PORT: "8080" }).publicListener, { host: "0.0.0.0", port: 8080 });
  assert.throws(() => loadConfig({ ...base, P2W_PUBLIC_PORT: "31415" }), /must differ/);
  assert.throws(() => loadConfig({ ...base, P2W_PORT: "9000", P2W_PUBLIC_PORT: "9000" }), /must differ/);
  assert.throws(() => loadConfig({ ...base, P2W_PUBLIC_PORT: "on" }), /P2W_PUBLIC_PORT/);
  assert.deepEqual(loadConfig({ ...base, P2W_PORT: "0", P2W_PUBLIC_PORT: "0" }).publicListener, { host: "127.0.0.1", port: 0 });
});

test("web push: Pi2Web's own VAPID subject, an operator's mailto: or https: one, extra push hosts by exact name", () => {
  assert.deepEqual(loadConfig(base).push, { subject: "https://www.npmjs.com/package/pi2web", extraHosts: [] });
  assert.equal(loadConfig({ ...base, P2W_PUSH_SUBJECT: "mailto:ops@example.org" }).push.subject, "mailto:ops@example.org");
  assert.equal(loadConfig({ ...base, P2W_PUSH_SUBJECT: "https://example.org/contact" }).push.subject, "https://example.org/contact");
  for (const subject of ["mailto:pi-web@localhost", "http://example.org", "ops@example.org", "https://u:p@example.org", "mailto:a@b.c <x>"]) {
    assert.throws(() => loadConfig({ ...base, P2W_PUSH_SUBJECT: subject }), /P2W_PUSH_SUBJECT/, subject);
  }
  assert.deepEqual(loadConfig({ ...base, P2W_PUSH_HOSTS: " Push.Example.org, push2.example.org " }).push.extraHosts, ["push.example.org", "push2.example.org"]);
  for (const hosts of ["*.example.org", "127.0.0.1", "push.example.org:8443", "localhost", "https://push.example.org"]) {
    assert.throws(() => loadConfig({ ...base, P2W_PUSH_HOSTS: hosts }), /P2W_PUSH_HOSTS/, hosts);
  }
});
