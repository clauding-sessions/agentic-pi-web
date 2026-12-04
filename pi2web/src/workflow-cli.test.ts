import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createWorkflowService } from "@pi2web/workflows";
import { runWorkflowsCommand } from "./workflow-cli.ts";

test("workflows backup copies the data without the key; rotate-key re-encrypts; bad arguments print the usage", async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-wf-cli-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const stateDir = join(base, "state");
  const service = createWorkflowService({ agentDir: stateDir, startTriggers: false });
  service.store.create({ name: "Kept", nodes: [], connections: {} });
  const credential = service.credentials.create({ name: "Key", type: "httpHeaderAuth", data: { name: "X-Key", value: "s3cret" } });
  await service.close();

  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (text: string) => out.push(text), err: (text: string) => err.push(text) };
  const target = join(base, "backup");
  assert.equal(runWorkflowsCommand(["backup", target], stateDir, io, {}), 0);
  assert.ok(existsSync(join(target, "workflows.db")));
  assert.equal(existsSync(join(target, "workflows.key")), false, "the key stays out");
  assert.equal((JSON.parse(readFileSync(join(target, "manifest.json"), "utf8")) as { keyIncluded: boolean }).keyIncluded, false);
  assert.equal(runWorkflowsCommand(["backup", target], stateDir, io, {}), 1);
  assert.match(err.at(-1) ?? "", /is not empty/);

  const before = readFileSync(join(stateDir, "workflows.key"), "utf8");
  assert.equal(runWorkflowsCommand(["rotate-key"], stateDir, io, {}), 0);
  assert.notEqual(readFileSync(join(stateDir, "workflows.key"), "utf8"), before);
  const reopened = createWorkflowService({ agentDir: stateDir, startTriggers: false });
  assert.equal(reopened.credentials.decrypt(credential.id).data.value, "s3cret");
  await reopened.close();

  for (const args of [[], ["backup"], ["rotate-key", "x"], ["backup", target, "--new-key", "k"], ["restore"], ["backup", "--nope"]]) {
    assert.equal(runWorkflowsCommand(args, stateDir, io, {}), 2, args.join(" "));
  }
  assert.match(err.at(-1) ?? "", /^Usage: pi2web workflows/);
});
