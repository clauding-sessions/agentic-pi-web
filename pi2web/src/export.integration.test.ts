// The export against the real system pi with a mock model (T4.4): pi's own
// exporter writes the page, for a session at rest, one that is running, and
// one whose folder is gone; the answer carries the sandbox policy (S3).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip, type Call } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

let llm: MockLlm;
let home: string;

before(async () => {
  if (skip) return;
  llm = await startMockLlm({ reply: () => ["Sure, <b>bold</b> </script><script>parent.hacked = 1</script>"] });
  home = mkdtempSync(join(tmpdir(), "p2w-export-real-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

async function settle(processes: { get(id: string): { running: boolean } | undefined }, id: string) {
  for (let i = 0; i < 200 && processes.get(id)?.running !== false; i++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 200 && processes.get(id)?.running; i++) await new Promise((r) => setTimeout(r, 50));
}

/** The session the page embeds (pi's template keeps it base64 in a JSON script). */
function sessionData(html: string): { header: { id: string }; entries: { type: string; message?: { role: string; content: unknown } }[] } {
  const match = /<script id="session-data" type="application\/json">([^<]*)<\/script>/.exec(html);
  assert.ok(match?.[1], "the page embeds the session");
  return JSON.parse(Buffer.from(match[1], "base64").toString("utf8"));
}

async function exported(call: Call, id: string) {
  const res = await call(`/api/sessions/${id}/export?inline=1`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-security-policy") ?? "", /^sandbox allow-scripts allow-popups;.*frame-ancestors 'none'$/);
  const html = await res.text();
  // The transcript's markup is data in the page, never markup of it.
  assert.doesNotMatch(html, /<script>parent\.hacked/);
  return sessionData(html);
}

const texts = (data: ReturnType<typeof sessionData>) =>
  data.entries.filter((e) => e.message?.role === "user" || e.message?.role === "assistant").map((e) => (typeof e.message?.content === "string" ? e.message.content : (e.message?.content as { text?: string }[])[0]?.text));

test("real pi: pi's exporter writes the page, at rest, running, and with the folder gone", { skip, timeout: 90_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  const project = join(home, "project");
  mkdirSync(project);
  const { sessionId } = (await (await call("/api/agent/new", { cwd: project, type: "prompt", message: "plan the kettle" })).json()) as { sessionId: string };
  await settle(processes, sessionId);

  // Its pi is running: the export reads the file and leaves the process alone.
  const proc = processes.get(sessionId);
  assert.ok(proc);
  const live = await exported(call, sessionId);
  assert.equal(live.header.id, sessionId);
  assert.deepEqual(texts(live), ["plan the kettle", "Sure, <b>bold</b> </script><script>parent.hacked = 1</script>"]);
  assert.equal(processes.get(sessionId), proc);

  await processes.close(sessionId);
  rmSync(project, { recursive: true });
  const gone = await exported(call, sessionId);
  assert.equal(texts(gone).length, 2);
  assert.equal(processes.get(sessionId), undefined, "exporting starts no session");
});
