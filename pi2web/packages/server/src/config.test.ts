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

test("the public listener: loopback 31416 by default, off, its own host, never the admin port", () => {
  assert.deepEqual(loadConfig(base).publicListener, { host: "127.0.0.1", port: 31416 });
  assert.equal(loadConfig({ ...base, P2W_PUBLIC_PORT: "off" }).publicListener, undefined);
  assert.deepEqual(loadConfig({ ...base, P2W_PUBLIC_HOST: "0.0.0.0", P2W_PUBLIC_PORT: "8080" }).publicListener, { host: "0.0.0.0", port: 8080 });
  assert.throws(() => loadConfig({ ...base, P2W_PUBLIC_PORT: "31415" }), /must differ/);
  assert.throws(() => loadConfig({ ...base, P2W_PORT: "9000", P2W_PUBLIC_PORT: "9000" }), /must differ/);
  assert.throws(() => loadConfig({ ...base, P2W_PUBLIC_PORT: "on" }), /P2W_PUBLIC_PORT/);
  assert.deepEqual(loadConfig({ ...base, P2W_PORT: "0", P2W_PUBLIC_PORT: "0" }).publicListener, { host: "127.0.0.1", port: 0 });
});
