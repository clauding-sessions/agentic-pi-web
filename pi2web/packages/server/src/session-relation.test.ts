// The relation a session's own file gives its pi (session-relation.ts).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sessionRelation } from "./session-relation.ts";

test("a subagent opens with its recorded resources; damaged metadata refuses to open", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "p2w-relation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "s.jsonl");
  const meta = (data: unknown) => JSON.stringify({ type: "custom", customType: "pi-web:subagent", data, id: "a", parentId: null });
  const snapshot = { version: 1, appendSystemPrompt: ["Look only."], tools: ["read"], loadSkills: false, loadExtensions: false };
  writeFileSync(file, `${JSON.stringify({ type: "session", id: "s" })}\n${meta({ version: 1, parentSessionId: "p", resourceSnapshot: snapshot })}\n`);
  const relation = await sessionRelation(file);
  assert.equal(relation?.kind, "subagent");
  assert.deepEqual(relation?.args.slice(0, 2), ["--tools", "read"]);
  assert.deepEqual(relation?.appendSystemPrompt, ["Look only."]);
  writeFileSync(file, `${JSON.stringify({ type: "session", id: "s" })}\n${meta({ version: 1, parentSessionId: "p", resourceSnapshot: { ...snapshot, tools: "all" } })}\n`);
  await assert.rejects(sessionRelation(file), { message: "This subagent's metadata cannot be read.", status: 409 } as object);
});
