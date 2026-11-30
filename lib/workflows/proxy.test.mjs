import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

// 12-security-ops.md §2: /workflows behind the password, health reachable but terse without it.
const originalPassword = process.env.PI_WEB_PASSWORD;
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false });
const { proxy, config } = await jiti.import("../../proxy.ts");
const { createWebSessionToken } = await jiti.import("../web-auth.ts");

before(() => { process.env.PI_WEB_PASSWORD = "secret"; });
after(() => {
  if (originalPassword === undefined) delete process.env.PI_WEB_PASSWORD;
  else process.env.PI_WEB_PASSWORD = originalPassword;
});

const request = (path, headers = {}) => new NextRequest(`http://localhost${path}`, { headers: { Host: "localhost", ...headers } });

test("the matcher covers the workflow pages", () => {
  assert.ok(config.matcher.includes("/workflows"));
  assert.ok(config.matcher.includes("/workflows/:path*"));
});

test("workflow pages and APIs need the password", () => {
  assert.equal(proxy(request("/workflows")).status, 307);
  assert.equal(proxy(request("/workflows/abc")).status, 307);
  assert.equal(proxy(request("/api/workflows")).status, 401);
});

test("health is reachable without a login and marks the caller anonymous, even if it claims otherwise", () => {
  const anonymous = proxy(request("/api/workflows/health", { "x-pi-web-authenticated": "1" }));
  assert.equal(anonymous.status, 200);
  assert.equal(anonymous.headers.get("x-middleware-request-x-pi-web-authenticated"), "0");
  const token = createWebSessionToken("secret");
  const signedIn = proxy(request("/api/workflows/health", { Cookie: `pi_web_session=${token}` }));
  assert.equal(signedIn.headers.get("x-middleware-request-x-pi-web-authenticated"), "1");
});

// A2.5: /webhook* stays outside the matcher, so it needs no password (its own auth guards it).
test("public webhook routes are outside the matcher", async () => {
  const { pathToRegexp } = await import("next/dist/compiled/path-to-regexp/index.js").catch(() => ({ pathToRegexp: undefined }));
  for (const pattern of config.matcher) {
    assert.ok(!/^\/(webhook|form|chat)/.test(pattern), `${pattern} must not cover public routes`);
    if (pathToRegexp) {
      for (const path of ["/webhook/abc", "/webhook-test/abc", "/webhook-waiting/x/y", "/form/abc", "/form-test/abc", "/form-waiting/x/y", "/chat/abc", "/chat-test/abc"]) {
        assert.equal(pathToRegexp(pattern).test(path), false, `${pattern} matches ${path}`);
      }
    }
  }
});

test("every page under app/ except /login and the public routes is behind the matcher", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const pages = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name));
      else if (entry.name === "page.tsx") pages.push(path.relative("app", dir).split(path.sep).join("/"));
    }
  };
  walk("app");
  const routes = pages.map((page) => `/${page.split("/").filter((segment) => !segment.startsWith("(")).join("/")}`.replace(/\/$/, "") || "/");
  for (const route of routes) {
    const top = `/${route.split("/")[1] ?? ""}`.replace(/\/$/, "") || "/";
    if (route === "/login") continue;
    assert.ok(config.matcher.includes(top) || config.matcher.includes(route), `${route} is not covered by the proxy matcher`);
  }
});
