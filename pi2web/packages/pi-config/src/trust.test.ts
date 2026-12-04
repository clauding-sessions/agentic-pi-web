import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { TrustStore } from "./trust.ts";

test("decisionSync reads the nearest decision as entry() does, and an unreadable file as none", async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-trust-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const agentDir = join(base, "agent");
  const project = join(base, "project");
  mkdirSync(join(project, "sub"), { recursive: true });
  mkdirSync(agentDir);
  const store = new TrustStore(agentDir);
  assert.equal(store.decisionSync(project), null, "no file: no decision");
  await store.trust(project);
  assert.equal(store.decisionSync(project), true);
  assert.equal(store.decisionSync(join(project, "sub")), true, "an ancestor's decision counts");
  assert.deepEqual(await store.entry(join(project, "sub")), { path: project, decision: true });
  writeFileSync(join(agentDir, "trust.json"), JSON.stringify({ [project]: false, [join(project, "sub")]: true }));
  assert.equal(store.decisionSync(project), false);
  assert.equal(store.decisionSync(join(project, "sub")), true, "the nearest wins");
  writeFileSync(join(agentDir, "trust.json"), "{ broken");
  assert.equal(store.decisionSync(project), null, "fails closed");
  writeFileSync(join(agentDir, "trust.json"), JSON.stringify({ ["__proto__"]: true }));
  assert.equal(store.decisionSync(project), null);
});
