// Project trust against the real system pi (T5.4): a project extension does
// not load while the folder is untrusted (pi skips it in RPC mode), and once
// Pi2Web saved the decision in pi's trust.json, the folder's next pi loads it.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { UI_EXTENSION, startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

let llm: MockLlm;
let home: string;

before(async () => {
  if (skip) return;
  llm = await startMockLlm({ reply: () => ["ok"] });
  home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-trust-real-")));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

test("pi loads a project's extension only after Pi2Web trusted the folder", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  const project = join(home, "project");
  mkdirSync(join(project, ".pi", "extensions"), { recursive: true });
  copyFileSync(UI_EXTENSION, join(project, ".pi", "extensions", "p2w-ui.ts"));
  // The page picks the folder first (it becomes a file root).
  assert.equal((await call("/api/cwd/validate", { cwd: project })).status, 200);

  const commands = async () => {
    const { sessionId } = (await (await call("/api/agent/new", { cwd: project, type: "ensure_session" })).json()) as { sessionId: string };
    const res = (await (await call(`/api/agent/${sessionId}`, { type: "get_commands" })).json()) as { data?: { commands?: { name: string }[] } };
    return { sessionId, names: (res.data?.commands ?? []).map((c) => c.name) };
  };
  const before = await commands();
  assert.ok(!before.names.some((n) => n.startsWith("p2w")), `untrusted: ${before.names.join(", ")}`);
  const status = (await (await call(`/api/project-trust?cwd=${encodeURIComponent(project)}`)).json()) as { requiresTrust: boolean; trusted: boolean };
  assert.deepEqual([status.requiresTrust, status.trusted], [true, false]);

  const trusted = await call("/api/project-trust", { cwd: project });
  assert.equal(trusted.status, 200);
  assert.equal(processes.get(before.sessionId), undefined, "the untrusted pi stopped");
  const after = await commands();
  assert.ok(after.names.some((n) => n.startsWith("p2w")), `trusted: ${after.names.join(", ")}`);
});
