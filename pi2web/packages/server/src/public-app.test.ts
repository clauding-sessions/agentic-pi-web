import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import type { P2wModule, ServerContext } from "./app.ts";
import { createApp } from "./app.ts";
import { AuthThrottle, Authenticator, SESSION_COOKIE } from "./auth.ts";
import { loadConfig } from "./config.ts";
import { DebugRegistry } from "./debug-registry.ts";
import { PUBLIC_DEFAULT_CSP, createPublicApp, hasPublicRoutes, publicListenerUrl } from "./public-app.ts";
import type { ProcessManager } from "./processes.ts";

const log = { info() {}, warn() {}, error() {} };

function context(env: Record<string, string> = {}): ServerContext {
  return {
    config: loadConfig({ HOME: "/home/u", ...env }),
    auth: new Authenticator("an-access-token-long-enough", randomBytes(32)),
    throttle: new AuthThrottle(),
    log,
    pi: { ok: true, path: "/usr/bin/pi", version: "1.8.0" },
    processes: {} as unknown as ProcessManager,
    debug: new DebugRegistry(),
    version: "test",
  };
}

const echo: P2wModule = {
  name: "echo",
  routes(app) {
    app.get("/api/echo", (c) => c.json({ admin: true }));
  },
  publicRoutes(app) {
    app.post("/webhook/*", async (c) =>
      c.json({ cookie: c.req.header("cookie") ?? null, authorization: c.req.header("authorization") ?? null, body: await c.req.text() }));
    app.get("/webhook/redirect", () => Response.redirect("https://example.com/", 303));
    app.get("/webhook/page", () => new Response("<p>hi</p>", { headers: { "content-type": "text/html", "content-security-policy": "default-src 'none'" } }));
  },
};

const request = (path: string, init: RequestInit = {}) => new Request(`http://127.0.0.1:31416${path}`, init);

test("only the routes modules mark public: the admin API, the SPA and the login are not there", async () => {
  const ctx = context();
  const app = createPublicApp(ctx, [echo]);
  for (const path of ["/api/echo", "/api/health", "/api/web-auth", "/api/status", "/api/agent/debug", "/api/workflows", "/", "/login", "/index.html", "/manifest.webmanifest", "/assets/x.js"]) {
    const res = await app.fetch(request(path));
    assert.equal(res.status, 404, path);
    assert.equal(await res.text(), "Not found");
  }
  // A logged-in cookie changes nothing, nor does a valid access token or Basic credential.
  const cookie = `${SESSION_COOKIE}=${ctx.auth.issueSession()}`;
  assert.equal((await app.fetch(request("/api/echo", { headers: { cookie } }))).status, 404);
  assert.equal((await app.fetch(request("/?token=an-access-token-long-enough"))).status, 404);
  const basic = `Basic ${Buffer.from("p2w:an-access-token-long-enough").toString("base64")}`;
  assert.equal((await app.fetch(request("/api/echo", { headers: { authorization: basic } }))).status, 404);
  assert.equal((await app.fetch(request("/api/web-auth", { method: "POST", body: JSON.stringify({ password: "an-access-token-long-enough" }), headers: { "content-type": "application/json" } }))).status, 404);
  // The admin app still serves it, behind the login.
  const admin = createApp(ctx, [echo]);
  assert.equal((await admin.request("http://127.0.0.1/api/echo", { headers: { host: "127.0.0.1" } })).status, 401);
});

test("a public route never sees cookies; its own Authorization and body stay", async () => {
  const ctx = context();
  const app = createPublicApp(ctx, [echo]);
  const res = await app.fetch(request("/webhook/x", {
    method: "POST",
    body: "payload",
    headers: { cookie: `${SESSION_COOKIE}=${ctx.auth.issueSession()}; other=1`, authorization: "Bearer hook-secret", origin: "https://evil.example" },
  }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { cookie: null, authorization: "Bearer hook-secret", body: "payload" });
});

test("answers get safe defaults unless the route set its own", async () => {
  const app = createPublicApp(context(), [echo]);
  const json = await app.fetch(request("/webhook/x", { method: "POST", body: "" }));
  assert.equal(json.headers.get("content-security-policy"), PUBLIC_DEFAULT_CSP);
  assert.equal(json.headers.get("x-content-type-options"), "nosniff");
  assert.equal(json.headers.get("referrer-policy"), "no-referrer");
  assert.equal(json.headers.get("cache-control"), "no-store");
  const page = await app.fetch(request("/webhook/page"));
  assert.equal(page.headers.get("content-security-policy"), "default-src 'none'");
  // Response.redirect has immutable headers: still answered, with the defaults.
  const redirect = await app.fetch(request("/webhook/redirect"));
  assert.equal(redirect.status, 303);
  assert.equal(redirect.headers.get("location"), "https://example.com/");
  assert.equal(redirect.headers.get("x-content-type-options"), "nosniff");
});

test("an error inside a public route is a bare 500", async () => {
  const ctx = { ...context(), log: { ...log, error: () => {} } };
  const app = createPublicApp(ctx, [{ name: "boom", routes() {}, publicRoutes(a) { a.get("/webhook/boom", () => { throw new Error("secret detail"); }); } }]);
  const res = await app.fetch(request("/webhook/boom"));
  assert.equal(res.status, 500);
  assert.equal(await res.text(), "Internal error");
});

test("hasPublicRoutes and the listener's URL", () => {
  assert.equal(hasPublicRoutes([echo]), true);
  assert.equal(hasPublicRoutes([{ name: "x", routes() {} }]), false);
  assert.equal(publicListenerUrl({ host: "127.0.0.1", port: 31416 }), "http://127.0.0.1:31416");
  assert.equal(publicListenerUrl({ host: "127.0.0.1", port: 31416 }, "pi.lan:31415"), "http://127.0.0.1:31416");
  assert.equal(publicListenerUrl({ host: "0.0.0.0", port: 31416 }, "pi.lan:31415"), "http://pi.lan:31416");
  assert.equal(publicListenerUrl({ host: "::", port: 9 }, "[::1]:31415"), "http://[::1]:9");
  assert.equal(publicListenerUrl({ host: "0.0.0.0", port: 9 }, "bad host/x"), "http://127.0.0.1:9");
  assert.equal(publicListenerUrl({ host: "::1", port: 9 }), "http://[::1]:9");
});
