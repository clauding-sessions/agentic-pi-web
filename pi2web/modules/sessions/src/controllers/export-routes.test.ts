// The export route on the fake pi: the sandbox header on every answer that
// carries the page, the private temporary folder, refusals (from Pi Web's
// export-route test). pi's real exporter and a browser that runs the page:
// src/export.integration.test.ts and src/export.e2e.test.ts.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fakeExportHtml, fakePiTestApp } from "@pi2web/server/testing";
import type { ExportPiHtml } from "@pi2web/server";
import { EXPORT_CSP } from "../services/session-export.ts";
import { sessionsModule } from "../index.ts";

type T = { after(fn: () => unknown): void };
const ID = "11111111-1111-4111-8111-111111111111";

function setup(t: T, exportHtml?: ExportPiHtml) {
  const root = mkdtempSync(join(tmpdir(), "p2w-export-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "sessions", "--w--");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `2026-01-01T00-00-00-000Z_${ID}.jsonl`);
  const records = [
    { type: "session", version: 3, id: ID, timestamp: "2026-01-01T00:00:00.000Z", cwd: join(root, "gone") },
    { type: "message", id: "aaaaaaaa", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: "hello" } },
  ];
  writeFileSync(path, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const { call, processes } = fakePiTestApp([sessionsModule], { PI_CODING_AGENT_DIR: root, P2W_STATE_DIR: join(root, "state") }, "/usr/bin/pi", { exportHtml });
  t.after(() => processes.closeAll());
  return { root, path, call, processes };
}

test("the export is pi's page, served sandboxed and unframeable", async (t) => {
  let output = "";
  const { path, call } = setup(t, async (file, out, options) => {
    output = out;
    // Private to this request; pi runs in it, not in the session's (gone) folder.
    assert.equal(statSync(dirname(out)).mode & 0o777, 0o700);
    assert.equal(options.cwd, dirname(out));
    await fakeExportHtml(file, out);
  });
  const res = await call(`/api/sessions/${ID}/export`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
  const csp = res.headers.get("content-security-policy") ?? "";
  assert.equal(csp, EXPORT_CSP);
  // S3, as the task names it; the rest only narrows.
  assert.match(csp, /(^|; )sandbox allow-scripts allow-popups(;|$)/);
  assert.match(csp, /(^|; )frame-ancestors 'none'(;|$)/);
  assert.doesNotMatch(csp, /allow-same-origin|'self'|https?:|\*/);
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("content-disposition"), `attachment; filename="pi-session-2026-01-01T00-00-00-000Z_${ID}.html"; filename*=UTF-8''pi-session-2026-01-01T00-00-00-000Z_${ID}.html`);
  const body = await res.text();
  assert.match(body, /<p>2 lines<\/p>/);
  assert.match(body, new RegExp(`<title>${path.split("/").pop()}</title>`));
  assert.equal(res.headers.get("content-length"), String(Buffer.byteLength(body)));
  // Nothing is left behind.
  assert.equal(existsSync(dirname(output)), false);

  const inline = await call(`/api/sessions/${ID}/export?inline=1`);
  assert.match(inline.headers.get("content-disposition") ?? "", /^inline; /);
  assert.equal(inline.headers.get("content-security-policy"), EXPORT_CSP);
  await inline.body?.cancel();
});

test("refusals: unknown, invalid, unsaved, and a failed pi", async (t) => {
  let fail = false;
  let output = "";
  const { root, call, processes } = setup(t, async (file, out) => {
    output = out;
    if (fail) throw new Error("pi exited with code 1: secret detail");
    await fakeExportHtml(file, out);
  });
  assert.equal((await call(`/api/sessions/22222222-2222-4222-8222-222222222222/export`)).status, 404);
  assert.equal((await call(`/api/sessions/bad%20id/export`)).status, 400);
  assert.equal((await call(`/api/sessions/${ID}/export?inline=yes`)).status, 400);

  // pi runs it, but has not written it yet.
  await processes.open({ cwd: root, sessionId: "fresh" });
  const unsaved = await call(`/api/sessions/fresh/export`);
  assert.equal(unsaved.status, 409);
  assert.deepEqual(await unsaved.json(), { error: "Nothing to export yet: the session has not been saved" });

  fail = true;
  const failed = await call(`/api/sessions/${ID}/export`);
  assert.equal(failed.status, 500);
  // A short message, never pi's own text (S11); an error answer is not the page.
  assert.deepEqual(await failed.json(), { error: "pi could not export the session" });
  assert.match(failed.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  assert.equal(existsSync(dirname(output)), false);
});

test("a link at the output is not followed", async (t) => {
  const { call } = setup(t, async (_file, out) => {
    const target = join(dirname(out), "elsewhere.html");
    writeFileSync(target, "<p>not pi's</p>");
    const { symlinkSync } = await import("node:fs");
    symlinkSync(target, out);
  });
  const res = await call(`/api/sessions/${ID}/export`);
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: "pi could not export the session" });
});

test("a user's click from an installed app's window may open the export", async (t) => {
  const { call } = setup(t);
  const navigation = { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-user": "?1" };
  const res = await call(`/api/sessions/${ID}/export?inline=1`, undefined, "GET", navigation);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-security-policy"), EXPORT_CSP);
  await res.body?.cancel();
  // Not a script's request, and no other session route.
  assert.equal((await call(`/api/sessions/${ID}/export`, undefined, "GET", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" })).status, 403);
  assert.equal((await call(`/api/sessions/${ID}`, undefined, "GET", navigation)).status, 403);
});
