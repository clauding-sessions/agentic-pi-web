import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RpcExitError } from "@pi2web/pi-rpc";
import { createApp, type Logger, type P2wModule, type ServerContext } from "./app.ts";
import { AuthThrottle, Authenticator } from "./auth.ts";
import { DebugRegistry } from "./debug-registry.ts";
import { loadConfig } from "./config.ts";
import { ProcessManager } from "./processes.ts";
import { ServiceError } from "./service-error.ts";

const TOKEN = "t".repeat(43);
const ORIGIN = "http://127.0.0.1:31415";

function setup(options: { env?: Record<string, string>; modules?: P2wModule[]; credential?: string | null } = {}) {
  const errors: unknown[] = [];
  const log: Logger = { info() {}, warn() {}, error: (_m, e) => errors.push(e) };
  const config = loadConfig({ HOME: "/home/u", ...options.env });
  const credential = options.credential === null ? undefined : (options.credential ?? TOKEN);
  const ctx: ServerContext = {
    config,
    auth: new Authenticator(credential, randomBytes(32)),
    throttle: new AuthThrottle(),
    log,
    pi: { ok: true, path: "/usr/bin/pi", version: "1.8.0" },
    processes: new ProcessManager({ piPath: undefined, env: {}, idleTimeoutMs: 0, maxProcesses: 1, log }),
    debug: new DebugRegistry(),
    version: "0.0.0-test",
  };
  const app = createApp(ctx, options.modules ?? []);
  const request = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
    app.request(`${ORIGIN}${path}`, { ...init, headers: { host: "127.0.0.1:31415", ...init.headers } });
  return { app, ctx, errors, request };
}

async function login(request: ReturnType<typeof setup>["request"], password = TOKEN): Promise<string> {
  const res = await request("/api/web-auth", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ password }),
  });
  assert.equal(res.status, 200);
  const cookie = res.headers.get("set-cookie") ?? "";
  assert.match(cookie, /p2w_session=v1\./);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  return cookie.split(";")[0] ?? "";
}

const basic = (pass: string) => `Basic ${Buffer.from(`pi:${pass}`).toString("base64")}`;

test("an unknown Host is refused before anything else (DNS rebinding)", async () => {
  const { request } = setup();
  const res = await request("/api/health", { headers: { host: "rebind.evil.example" } });
  assert.equal(res.status, 403);
});

test("without login: API answers 401, pages redirect, the login page and health stay public", async () => {
  const { request } = setup();
  const api = await request("/api/status");
  assert.equal(api.status, 401);
  assert.match(api.headers.get("www-authenticate") ?? "", /^Basic realm="Pi2Web"/);
  const page = await request("/sessions/abc?x=1");
  assert.equal(page.status, 302);
  assert.equal(page.headers.get("location"), "/login?next=%2Fsessions%2Fabc%3Fx%3D1");
  assert.equal((await request("/")).headers.get("location"), "/login");
  assert.equal((await request("/login")).status, 200);
  assert.equal((await request("/api/health")).status, 200);
  assert.deepEqual(await (await request("/api/web-auth")).json(), { enabled: true, mode: "token", authenticated: false });
});

test("login with the token sets a session cookie that unlocks the API", async () => {
  const { request } = setup();
  const cookie = await login(request);
  const res = await request("/api/status", { headers: { cookie } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { version: "0.0.0-test", pi: { ok: true, version: "1.8.0" } });
  const logout = await request("/api/web-auth", { method: "DELETE", headers: { cookie, origin: ORIGIN } });
  assert.match(logout.headers.get("set-cookie") ?? "", /p2w_session=;/);
});

test("a wrong credential is throttled, and the right one is refused while blocked", async () => {
  const { request } = setup();
  const attempt = (password: string) =>
    request("/api/web-auth", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password }),
    });
  assert.equal((await attempt("wrong")).status, 401);
  const blocked = await attempt(TOKEN);
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
});

test("CSRF: form posts and cross-site requests are refused even with a cookie", async () => {
  const { request } = setup();
  const cookie = await login(request);
  const form = await request("/api/web-auth", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `password=${TOKEN}`,
  });
  assert.equal(form.status, 415);
  const crossSite: Record<string, string>[] = [
    { origin: "http://evil.example" },
    { "sec-fetch-site": "cross-site" },
    { origin: "http://127.0.0.1:3000", "sec-fetch-site": "same-site" },
  ];
  for (const headers of crossSite) {
    const res = await request("/api/status", { headers: { cookie, ...headers } });
    assert.equal(res.status, 403, JSON.stringify(headers));
  }
});

test("Basic auth works for API clients only and shares the throttle", async () => {
  const { request } = setup();
  assert.equal((await request("/api/status", { headers: { authorization: basic(TOKEN) } })).status, 200);
  assert.equal((await request("/sessions", { headers: { authorization: basic(TOKEN) } })).status, 302);
  assert.equal((await request("/api/status", { headers: { authorization: basic("nope") } })).status, 401);
  assert.equal((await request("/api/status", { headers: { authorization: basic(TOKEN) } })).status, 429);
});

test("the startup URL's token logs in and is removed from the address", async () => {
  const { request } = setup();
  const ok = await request(`/sessions/1?token=${TOKEN}&tab=files`);
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get("location"), "/sessions/1?tab=files");
  assert.match(ok.headers.get("set-cookie") ?? "", /p2w_session=v1\./);
  const bad = await request("/?token=wrong");
  assert.equal(bad.headers.get("location"), "/login");
  assert.equal(bad.headers.get("set-cookie"), null);
});

test("the token login stays on this site when the path starts with two slashes", async () => {
  const { request } = setup();
  for (const path of ["//evil.example/x", "///evil.example", "/%2Fevil.example"]) {
    const res = await request(`${path}?token=${TOKEN}`);
    assert.equal(res.status, 303);
    const location = res.headers.get("location") ?? "";
    assert.equal(new URL(location, ORIGIN).origin, ORIGIN, `${path} → ${location}`);
  }
});

test("the token in the URL is ignored when a password is configured", async () => {
  const { request } = setup({ env: { P2W_PASSWORD: "pw" }, credential: "pw" });
  const res = await request("/?token=pw");
  assert.equal(res.headers.get("location"), "/login");
});

test("encoded and odd paths cannot reach the API without login", async () => {
  const { request } = setup();
  for (const path of [
    "/%61pi/status",
    "/api%2Fstatus",
    "/assets/%2e%2e/api/status",
    "/assets/..%2Fapi/status",
    "/assets/../api/status",
    "/login/../api/status",
    "//api/status",
    "/API/status",
    "/api/status/",
    "/api/./status",
  ]) {
    const res = await request(path);
    const json = /json/.test(res.headers.get("content-type") ?? "");
    assert.ok(res.status !== 200 || !json, path);
    assert.doesNotMatch(await res.text(), /0\.0\.0-test/, path);
  }
});

test("module routes are registered with one line and sit behind auth", async () => {
  const module: P2wModule = { name: "demo", routes: (app) => app.get("/api/demo", (c) => c.json({ demo: true })) };
  const { request } = setup({ modules: [module] });
  assert.equal((await request("/api/demo")).status, 401);
  const cookie = await login(request);
  assert.deepEqual(await (await request("/api/demo", { headers: { cookie } })).json(), { demo: true });
});

test("the debug snapshot is behind auth (its shape: debug.test.ts)", async () => {
  const { request } = setup();
  assert.equal((await request("/api/agent/debug")).status, 401);
  const cookie = await login(request);
  const body = (await (await request("/api/agent/debug", { headers: { cookie } })).json()) as { sessions: unknown[]; session: unknown };
  assert.deepEqual([body.sessions, body.session], [[], null]);
});

test("process errors carry their own short message and status", async () => {
  const module: P2wModule = {
    name: "open",
    routes: (app, ctx) => app.post("/api/open", async (c) => c.json(await ctx.processes.open({ cwd: "/tmp" }))),
  };
  const { request } = setup({ modules: [module], credential: null, env: { P2W_AUTH: "none" } });
  const res = await request("/api/open", { method: "POST" });
  assert.equal(res.status, 503);
  assert.match(((await res.json()) as { error: string }).error, /pi is not available/);
});

test("a request pi did not live to answer is a 503, not an internal error", async () => {
  const module: P2wModule = {
    name: "exit",
    routes: (app) =>
      app.get("/api/exit", () => {
        throw new RpcExitError({ code: 0, signal: null });
      }),
  };
  const { request, errors } = setup({ modules: [module], credential: null, env: { P2W_AUTH: "none" } });
  const res = await request("/api/exit");
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: "The session's pi stopped." });
  assert.deepEqual(errors, []);
});

test("a service's refusal becomes its status, with its message and details", async () => {
  const module: P2wModule = {
    name: "refuse",
    routes: (app) =>
      app.get("/api/refuse", () => {
        throw new ServiceError("conflict", "Wait for the reply", { code: "busy", error: "not this" });
      }),
  };
  const { request, errors } = setup({ modules: [module], credential: null, env: { P2W_AUTH: "none" } });
  const res = await request("/api/refuse");
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { code: "busy", error: "Wait for the reply" });
  assert.deepEqual(errors, []);
});

test("internal errors are logged, never sent", async () => {
  const module: P2wModule = {
    name: "boom",
    routes: (app) =>
      app.get("/api/boom", () => {
        throw new Error("ENOENT: /home/u/.pi/agent/secret");
      }),
  };
  const { request, errors } = setup({ modules: [module], credential: null, env: { P2W_AUTH: "none" } });
  const res = await request("/api/boom");
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: "Internal error" });
  assert.equal(errors.length, 1);
  assert.match(res.headers.get("content-security-policy") ?? "", /sandbox/, "error answers get security headers");
});

test("request bodies are limited, with per-path exceptions", async () => {
  const module: P2wModule = {
    name: "upload",
    bodyLimits: [{ path: /^\/api\/upload$/, maxBytes: 4 * 1024 * 1024 }],
    routes: (app) => {
      app.post("/api/echo", async (c) => c.json({ size: (await c.req.text()).length }));
      app.post("/api/upload", async (c) => c.json({ size: (await c.req.text()).length }));
    },
  };
  const { request } = setup({ modules: [module], credential: null, env: { P2W_AUTH: "none" } });
  const big = "x".repeat(2 * 1024 * 1024);
  const headers = { "content-type": "application/json", "content-length": String(big.length) };
  assert.equal((await request("/api/echo", { method: "POST", headers, body: big })).status, 413);
  assert.equal((await request("/api/upload", { method: "POST", headers, body: big })).status, 200);
});

test("security headers: sandboxed API, strict page CSP, no caching of API answers", async () => {
  const { request } = setup();
  const api = await request("/api/health");
  assert.match(api.headers.get("content-security-policy") ?? "", /sandbox/);
  assert.equal(api.headers.get("cache-control"), "no-store");
  assert.equal(api.headers.get("x-content-type-options"), "nosniff");
  const page = await request("/login");
  assert.match(page.headers.get("content-security-policy") ?? "", /img-src 'self' data: blob:/);
  assert.equal(page.headers.get("x-frame-options"), "SAMEORIGIN");
  const refused = await request("/x", { headers: { host: "evil.example" } });
  assert.equal(refused.headers.get("x-frame-options"), "SAMEORIGIN");
});

test("auth none (loopback opt-out) needs no login", async () => {
  const { request } = setup({ credential: null, env: { P2W_AUTH: "none" } });
  assert.equal((await request("/api/status")).status, 200);
  assert.equal((await request("/")).status, 200);
});

test("serves the SPA and never a file outside it", async () => {
  const root = mkdtempSync(join(tmpdir(), "p2w-web-"));
  const web = join(root, "web");
  mkdirSync(join(web, "assets"), { recursive: true });
  writeFileSync(join(web, "index.html"), "<!doctype html><title>SPA</title>");
  writeFileSync(join(web, "assets", "app-abc.js"), "console.log(1)");
  writeFileSync(join(root, "secret.txt"), "SECRET");
  const { request } = setup({ env: { P2W_WEB_DIR: web, P2W_AUTH: "none" }, credential: null });
  const asset = await request("/assets/app-abc.js");
  assert.equal(asset.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.match(asset.headers.get("cache-control") ?? "", /immutable/);
  assert.match(await (await request("/some/client/route")).text(), /SPA/);
  assert.equal((await request("/assets/missing.js")).status, 404);
  for (const path of ["/assets/..%2F..%2Fsecret.txt", "/..%2fsecret.txt", "/%2e%2e/secret.txt", "/assets/%2e%2e/%2e%2e/secret.txt"]) {
    const res = await request(path);
    assert.doesNotMatch(await res.text(), /SECRET/, path);
  }
});

test("the SPA's inline theme script is allowed by its hash, and nothing else inline", async () => {
  const web = mkdtempSync(join(tmpdir(), "p2w-web-"));
  const theme = "document.documentElement.dataset.theme='dark'";
  writeFileSync(join(web, "index.html"), `<!doctype html><script>${theme}</script><script type="module" src="/assets/a.js"></script>`);
  const { request } = setup({ env: { P2W_WEB_DIR: web, P2W_AUTH: "none" }, credential: null });
  const csp = (await request("/workflows/abc")).headers.get("content-security-policy") ?? "";
  const hash = `sha256-${createHash("sha256").update(theme).digest("base64")}`;
  assert.match(csp, new RegExp(`script-src 'self' '${hash.replace(/[+/]/g, "\\$&")}';`));
  assert.doesNotMatch(csp, /unsafe-inline'[^;]*;\s*style-src/);
  // Assets keep the page CSP without hashes.
  writeFileSync(join(web, "offline.html"), "<!doctype html><p>offline</p>");
  assert.match((await request("/offline.html")).headers.get("content-security-policy") ?? "", /script-src 'self';/);
});

test("the manifest names the app from P2W_APP_NAME and is public", async () => {
  const { request } = setup({ env: { P2W_APP_NAME: "  Work Pi \n" } });
  const res = await request("/manifest.webmanifest");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/manifest+json");
  const manifest = (await res.json()) as { name: string; short_name: string; start_url: string };
  assert.deepEqual([manifest.name, manifest.short_name, manifest.start_url], ["Work Pi", "Work Pi", "/"]);
  const fallback = (await (await setup().request("/manifest.webmanifest")).json()) as { name: string };
  assert.equal(fallback.name, "Pi2Web");
});
