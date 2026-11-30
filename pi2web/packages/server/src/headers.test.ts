import assert from "node:assert/strict";
import { test } from "node:test";
import { API_CSP, isFrameAncestorSource, pageCsp, pageHeaders } from "./headers.ts";

test("page CSP allows only our own origin for scripts, images, frames and connections", () => {
  const csp = pageCsp({ frameAncestors: [], scriptHashes: ["sha256-abc"] });
  assert.match(csp, /script-src 'self' 'sha256-abc'(;|$)/);
  assert.match(csp, /img-src 'self' data: blob:(;|$)/);
  assert.match(csp, /connect-src 'self'(;|$)/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'none'/);
  assert.doesNotMatch(csp, /unsafe-eval|https:|\*/);
});

test("frame ancestors: own origin plus configured sources", () => {
  const headers = new Map(pageHeaders({ frameAncestors: ["https://portal.example"] }));
  assert.match(headers.get("Content-Security-Policy") ?? "", /frame-ancestors 'self' https:\/\/portal\.example$/);
  assert.equal(headers.has("X-Frame-Options"), false);
  assert.equal(new Map(pageHeaders({ frameAncestors: [] })).get("X-Frame-Options"), "SAMEORIGIN");
});

test("frame ancestor sources cannot inject directives or keywords", () => {
  for (const ok of ["https://portal.example", "http://localhost:*", "*.example.com", "https:", "[::1]:8080"]) {
    assert.ok(isFrameAncestorSource(ok), ok);
  }
  for (const bad of ["'self'", "a; script-src *", "a b", "https://x,y", "'unsafe-inline'", ""]) {
    assert.ok(!isFrameAncestorSource(bad), bad);
  }
});

test("API answers are sandboxed and unframeable", () => {
  assert.match(API_CSP, /default-src 'none'/);
  assert.match(API_CSP, /frame-ancestors 'none'/);
  assert.match(API_CSP, /sandbox/);
});
