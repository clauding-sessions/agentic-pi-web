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
