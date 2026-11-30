import assert from "node:assert/strict";
import { test } from "node:test";
import { guard, isJsonContentType, type GuardRequest } from "./request-guard.ts";

function req(method: string, url: string, headers: Record<string, string>): GuardRequest {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { method, url, header: (name) => lower[name] };
}
const opts = { allowedHosts: ["pi.example.com"] };
const local = "http://127.0.0.1:31415";

test("Host: loopback names, IP literals and allowed hosts only", () => {
  for (const host of ["127.0.0.1:31415", "localhost:31415", "app.localhost", "[::1]:31415", "192.168.1.5:31415", "pi.example.com", "PI.EXAMPLE.COM."]) {
    assert.equal(guard(req("GET", `${local}/`, { host }), opts), "ok", host);
  }
  for (const host of ["evil.example", "pi.example.com.evil.example", "user@127.0.0.1", "127.0.0.1/x", "", "a b"]) {
    assert.equal(guard(req("GET", `${local}/`, { host }), opts), "bad-host", host);
  }
  assert.equal(guard(req("GET", `${local}/`, {}), opts), "bad-host");
});

test("API: same-origin browsers and non-browser clients pass", () => {
  const host = "127.0.0.1:31415";
  assert.equal(guard(req("GET", `${local}/api/x`, { host, origin: local, "sec-fetch-site": "same-origin" }), opts), "ok");
  assert.equal(guard(req("POST", `${local}/api/x`, { host }), opts), "ok");
  assert.equal(guard(req("POST", `${local}/api/x`, { host, "sec-fetch-site": "none" }), opts), "ok");
});

// same-site covers other ports on the same host (a dev server on
// localhost:3000), which SameSite cookies do not stop.
test("API: cross-origin, cross-site and same-site requests are refused", () => {
  const host = "127.0.0.1:31415";
  const cases: Record<string, string>[] = [
    { host, origin: "http://evil.example" },
    { host, origin: "http://127.0.0.1:3000" },
    { host, origin: "null" },
    { host, origin: "https://127.0.0.1:31415" },
    { host, "sec-fetch-site": "cross-site" },
    { host, "sec-fetch-site": "same-site" },
    { host, origin: local, "sec-fetch-site": "cross-site" },
  ];
  for (const headers of cases) {
    assert.equal(guard(req("POST", `${local}/api/x`, headers), opts), "cross-origin", JSON.stringify(headers));
    assert.equal(guard(req("GET", `${local}/api/x`, headers), opts), "cross-origin", JSON.stringify(headers));
  }
});

test("pages: cross-site GET is a normal navigation, cross-site POST is not", () => {
  const headers = { host: "127.0.0.1:31415", origin: "http://evil.example", "sec-fetch-site": "cross-site" };
  assert.equal(guard(req("GET", `${local}/`, headers), opts), "ok");
  assert.equal(guard(req("POST", `${local}/login`, headers), opts), "cross-origin");
});

test("TLS relay rewriting only the scheme is accepted with Fetch Metadata", () => {
  const base = { host: "tunnel.example", origin: "https://tunnel.example", "x-forwarded-proto": "https" };
  const o = { allowedHosts: ["tunnel.example"] };
  assert.equal(guard(req("POST", "http://tunnel.example/api/x", { ...base, "sec-fetch-site": "same-origin" }), o), "ok");
  assert.equal(guard(req("POST", "http://tunnel.example/api/x", base), o), "cross-origin");
  const otherHost = { ...base, origin: "https://evil.example", "sec-fetch-site": "same-origin" };
  assert.equal(guard(req("POST", "http://tunnel.example/api/x", otherHost), o), "cross-origin");
});

test("user navigations to listed paths pass without Origin", () => {
  const nav = { host: "127.0.0.1:31415", "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-user": "?1" };
  const o = { ...opts, navigationPaths: [/^\/api\/sessions\/[^/]+\/export$/] };
  assert.equal(guard(req("GET", `${local}/api/sessions/abc/export`, nav), o), "ok");
  assert.equal(guard(req("GET", `${local}/api/sessions/abc/fork`, nav), o), "cross-origin");
  assert.equal(guard(req("GET", `${local}/api/sessions/abc/export`, { ...nav, "sec-fetch-user": "?0" }), o), "cross-origin");
  assert.equal(guard(req("POST", `${local}/api/sessions/abc/export`, nav), o), "cross-origin");
});

test("JSON content types", () => {
  assert.ok(isJsonContentType("application/json; charset=utf-8"));
  assert.ok(isJsonContentType("application/merge-patch+json"));
  assert.ok(!isJsonContentType("text/plain"));
  assert.ok(!isJsonContentType("application/x-www-form-urlencoded"));
  assert.ok(!isJsonContentType(undefined));
});
