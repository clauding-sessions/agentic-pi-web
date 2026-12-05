import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakePiApp } from "../test-support.ts";

type T = { after(fn: () => unknown): void };

/** A session `s1` whose `!` command wrote a full output log. */
function sessionWithBashLog(t: T) {
  const dir = mkdtempSync(join(tmpdir(), "p2w-input-"));
  const log = join(tmpdir(), `pi-bash-p2w${process.pid}.log`);
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(log, { force: true });
  });
  writeFileSync(log, "line 1\nline 2\n");
  mkdirSync(join(dir, "--tmp--"));
  const lines = [
    { type: "session", version: 3, id: "s1", timestamp: "2026-01-01T00:00:00Z", cwd: tmpdir() },
    { type: "message", id: "b1", parentId: null, message: { role: "bashExecution", command: "seq", output: "…", fullOutputPath: log } },
  ];
  writeFileSync(join(dir, "--tmp--", "2026-01-01T00-00-00-000Z_s1.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return { dir, log };
}

test("a `!` command's full output: only a pi log the session names", async (t) => {
  const { dir, log } = sessionWithBashLog(t);
  const { call, processes } = fakePiApp({ PI_CODING_AGENT_SESSION_DIR: dir });
  t.after(() => processes.closeAll());
  const url = (path: string, extra = "") => `/api/agent/s1/bash-output?path=${encodeURIComponent(path)}${extra}`;

  const inline = await call(url(log));
  assert.equal(inline.status, 200);
  assert.deepEqual(await inline.json(), { success: true, data: { output: "line 1\nline 2\n" } });
  const download = await call(url(log, "&download=1"));
  assert.equal(download.headers.get("content-disposition"), 'attachment; filename="bash-output.log"');
  assert.equal(await download.text(), "line 1\nline 2\n");

  const other = join(tmpdir(), "pi-bash-not-this-session.log");
  assert.equal((await call(url(other))).status, 403, "a log the session does not name");
  assert.equal((await call(url("/etc/passwd"))).status, 400, "not a pi log");
  assert.equal((await call(`/api/agent/missing/bash-output?path=${encodeURIComponent(log)}`)).status, 403);
  assert.equal((await call("/api/agent/s1/bash-output")).status, 400, "no path");
});

test("images are checked before they reach pi", async (t) => {
  const { call, processes } = fakePiApp();
  t.after(() => processes.closeAll());
  const { sessionId } = (await (await call("/api/agent/new", { cwd: tmpdir(), type: "ensure_session" })).json()) as { sessionId: string };
  const png = { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" };
  const ok = await call(`/api/agent/${sessionId}`, { type: "prompt", message: "look", images: [png] });
  assert.equal(ok.status, 200);
  for (const images of [[{ ...png, data: "not base64!" }], [{ ...png, mimeType: "text/plain" }], Array(11).fill(png), "x"]) {
    const res = await call(`/api/agent/${sessionId}`, { type: "prompt", message: "look", images });
    assert.equal(res.status, 400, JSON.stringify(images).slice(0, 80));
    assert.equal(((await res.json()) as { code?: string }).code, "prompt_rejected", "the composer keeps the draft");
  }
});

test("queue modes: read from pi's settings, set through pi in every open session", async (t) => {
  const agentDir = mkdtempSync(join(tmpdir(), "p2w-agent-"));
  t.after(() => rmSync(agentDir, { recursive: true, force: true }));
  const { call, processes } = fakePiApp({ PI_CODING_AGENT_DIR: agentDir });
  t.after(() => processes.closeAll());
  assert.deepEqual(await (await call("/api/queue-modes")).json(), { steeringMode: "one-at-a-time", followUpMode: "one-at-a-time" });
  // An older file's queueMode is the steering mode, as pi reads it.
  writeFileSync(join(agentDir, "settings.json"), '\uFEFF{"queueMode":"all"}');
  assert.deepEqual(await (await call("/api/queue-modes")).json(), { steeringMode: "all", followUpMode: "one-at-a-time" });

  const { sessionId } = (await (await call("/api/agent/new", { cwd: tmpdir(), type: "ensure_session" })).json()) as { sessionId: string };
  const put = await call("/api/queue-modes", { followUpMode: "all" }, "PUT");
  assert.deepEqual(await put.json(), { steeringMode: "all", followUpMode: "all" });
  const state = (await (await call(`/api/agent/${sessionId}`)).json()) as { state: { followUpMode: string } };
  assert.equal(state.state.followUpMode, "all", "the open session has it at once");

  for (const body of [{}, { steeringMode: "sometimes" }]) {
    assert.equal((await call("/api/queue-modes", body, "PUT")).status, 400, JSON.stringify(body));
  }
  writeFileSync(join(agentDir, "settings.json"), "{broken");
  const broken = await call("/api/queue-modes");
  assert.equal(broken.status, 500);
  assert.deepEqual(await broken.json(), { error: "pi's settings.json is not valid JSON" });
});
