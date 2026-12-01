// Project trust against the real system pi (T5.4): trusting goes through pi's
// own `project_trust` event and pi writes trust.json; nothing of the project
// runs while it does. A session started afterwards loads the project's
// extension, one started before trusting did not.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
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

test("pi saves the trust decision itself; project code runs only in sessions after it", { skip, timeout: 120_000 }, async (t) => {
  const project = join(home, "project");
  const marker = join(home, "extension-ran");
  mkdirSync(join(project, ".pi", "extensions"), { recursive: true });
  writeFileSync(join(project, ".pi", "extensions", "marker.ts"), `import { appendFileSync } from "node:fs";\nexport default function () { appendFileSync(${JSON.stringify(marker)}, "ran\\n"); }\n`);
  const { call } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<Record<string, unknown>>;

  // A session before trust: pi skips the project's extension (RPC cannot ask).
  const first = await json(call("/api/agent/new", { cwd: project, type: "prompt", message: "hi" }));
  assert.equal(typeof first.sessionId, "string");
  assert.equal(existsSync(marker), false, "untrusted: the extension did not run");
  assert.equal((await json(call(`/api/project-trust?cwd=${encodeURIComponent(project)}`))).trusted, false);
  // While its run goes on, trusting waits (the dialog says so).
  const busy = await json(call("/api/project-trust", { cwd: project }));
  if (busy.reason !== "session-busy") assert.equal(busy.trusted, true);
  for (let i = 0; i < 200; i++) {
    const running = (await json(call("/api/agent/running"))).runningSessionIds as string[];
    if (!running.includes(first.sessionId as string)) break;
    await new Promise((r) => setTimeout(r, 50));
  }

  const trusted = await call("/api/project-trust", { cwd: project });
  assert.equal(trusted.status, 200);
  assert.deepEqual(await trusted.json(), { requiresTrust: true, trusted: true, decision: true, decisionPath: project, inherited: false });
  assert.deepEqual(JSON.parse(readFileSync(join(home, "agent", "trust.json"), "utf8")), { [project]: true }, "pi wrote its own file");
  assert.equal(existsSync(marker), false, "trusting ran nothing of the project");

  await json(call("/api/agent/new", { cwd: project, type: "prompt", message: "again" }));
  for (let i = 0; i < 100 && !existsSync(marker); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(existsSync(marker), "a session after trust loads the project's extension");
});
