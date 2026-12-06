/* eslint-disable @typescript-eslint/no-explicit-any -- the test reads JSON answers and events by path */
// A legacy `pi-subagents` extension next to the built-in subagents (T14.6,
// T7.3/9): a session that loads it warns as it starts and asks to uninstall it.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";
import { events } from "./remote.test-support.ts";

let llm: MockLlm;
let home: string;
const agentDir = () => join(home, "agent");

before(async () => {
  if (skip) return;
  llm = await startMockLlm({ reply: () => ["Hi"] });
  home = mkdtempSync(join(tmpdir(), "p2w-subagent-legacy-"));
  writeMockAgentDir(agentDir(), llm.baseUrl);
  mkdirSync(join(agentDir(), "agents"), { recursive: true });
  writeFileSync(join(agentDir(), "agents", "settings.json"), JSON.stringify({ version: 1, builtInEnabled: true }));
  mkdirSync(join(agentDir(), "extensions", "pi-subagents"), { recursive: true });
  writeFileSync(join(agentDir(), "extensions", "pi-subagents", "index.ts"), "export default function () {}\n");
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

test("real pi: a session that loads the legacy pi-subagents extension warns and asks to remove it", { skip, timeout: 120_000 }, async (t) => {
  const { call } = realPiTestApp(t, [...MODULES], home, agentDir());
  const { sessionId } = await json(call("/api/agent/new", { cwd: home, type: "ensure_session" }));
  const stream = await events(call as any, sessionId);
  t.after(() => stream.close());
  let notice: any;
  for (let i = 0; i < 300 && !notice; i++, await new Promise((r) => setTimeout(r, 100))) {
    notice = stream.seen.find((e) => e.type === "extension_ui_request" && e.method === "notify");
  }
  assert.ok(notice, "a notice reached the page");
  assert.equal(notice.notifyType, "warning");
  assert.match(notice.message, /The extension "pi-subagents" is installed \(.*pi-subagents\/index\.ts\)\..* Remove .*index\.ts from pi's extensions\./);
});
