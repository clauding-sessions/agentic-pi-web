import "../test-support/hermetic-env.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// 12 §3, §8.5: backup by the API module and offline; the offline key rotation leaves every credential
// readable with the new key through the server's own repository.
const root = mkdtempSync(join(tmpdir(), "pi-web-workflow-backup-"));
const agentDir = join(root, "agent");
test.after(() => rmSync(root, { recursive: true, force: true }));
import { createWorkflowService } from "./service.ts";
import { backupWorkflows } from "./backup.ts";
import { offlineBackup, rotateCredentialKey } from "./offline.ts";

test("backup (API and CLI) copies the database, the workflow files and the binaries, never the key", async () => {
  const service = createWorkflowService({ agentDir, host: { assertCwdAllowed: async () => {} }, startTriggers: false });
  const workflow = service.store.create({ name: "kept", nodes: [] });
  service.credentials.create({ name: "token", type: "httpHeaderAuth", data: { name: "X-Key", value: "secret-value" } });
  const manifest = backupWorkflows(service.db, agentDir, join(root, "api-backup"));
  assert.ok(manifest.migrations.includes(1));
  assert.ok(existsSync(join(root, "api-backup", "workflows.db")));
  assert.ok(existsSync(join(root, "api-backup", "workflows", `${workflow.id}.json`)));
  assert.equal(existsSync(join(root, "api-backup", "workflows.key")), false);
  assert.throws(() => backupWorkflows(service.db, agentDir, join(root, "api-backup")), /not empty/);
  const lines = [];
  offlineBackup(join(root, "cli-backup"), { dir: agentDir, binary: false, log: (line) => lines.push(line) });
  assert.ok(existsSync(join(root, "cli-backup", "workflows.db")));
  assert.match(lines.join("\n"), /key .* is not in the backup/);
  await service.close();
});

test("rotate-key re-encrypts every credential; the server reads them with the new key", async () => {
  const service = createWorkflowService({ agentDir, host: { assertCwdAllowed: async () => {} }, startTriggers: false });
  const before = service.credentials.list().map((entry) => service.credentials.decrypt(entry.id).data);
  const oldKey = readFileSync(join(agentDir, "workflows.key"), "utf8");
  await service.close();
  const { count } = rotateCredentialKey({ dir: agentDir, env: {}, log: () => {} });
  assert.equal(count, before.length);
  assert.notEqual(readFileSync(join(agentDir, "workflows.key"), "utf8"), oldKey);
  const reopened = createWorkflowService({ agentDir, host: { assertCwdAllowed: async () => {} }, startTriggers: false });
  assert.equal(reopened.credentials.keyStatus(), "ok");
  assert.deepEqual(reopened.credentials.list().map((entry) => reopened.credentials.decrypt(entry.id).data), before);
  assert.equal(reopened.executions.auditEntries({ action: "key_rotated" }).length, 1);
  await reopened.close();
  // A wrong --new-key is refused before anything changes.
  assert.throws(() => rotateCredentialKey({ dir: agentDir, env: {}, newKey: "short", log: () => {} }), /32 bytes/);
});
