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

test("a workflow agent opens with its node's resources, a builder with its tools; a side chat of either is a side chat", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "p2w-relation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "s.jsonl");
  const custom = (customType: string, data: unknown, id = "a") => JSON.stringify({ type: "custom", customType, data, id, parentId: null });
  const write = (...lines: string[]) => writeFileSync(file, `${[JSON.stringify({ type: "session", id: "s" }), ...lines].join("\n")}\n`);
  const run = { version: 1, workflowId: "wf", executionId: "e", nodeName: "Agent", subagentPolicy: { mode: "none" }, workflowTools: [{ name: "lookup", workflowId: "wf2" }] };

  write(custom("pi-web:workflow-run", { ...run, resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: ["read"], loadSkills: false, loadExtensions: false } }));
  const agent = await sessionRelation(file);
  assert.equal(agent?.kind, "workflow");
  assert.deepEqual(agent?.args.slice(0, 2), ["--tools", "read,lookup"]);
  assert.deepEqual(agent?.workflow, { kind: "workflow", workflowId: "wf", policy: { mode: "none", allowed: [], overrides: {} }, tools: [{ name: "lookup", description: "", workflowId: "wf2", timeoutMs: 300_000 }] });

  // Chat only without a snapshot: no tools at all, the entry still known.
  write(custom("pi-web:workflow-run", run), custom("pi-web:tool-selection", { version: 1, tools: [] }, "b"));
  const chat = await sessionRelation(file);
  assert.equal(chat?.kind, "workflow");
  assert.ok(chat?.args.includes("--no-tools"));

  write(custom("pi-web:workflow-run", { ...run, resourceSnapshot: { tools: "all" } }));
  await assert.rejects(sessionRelation(file), { status: 409 } as object);

  write(custom("pi-web:workflow-builder", { version: 1, workflowId: "wf" }));
  const builder = await sessionRelation(file);
  assert.equal(builder?.kind, "builder");
  assert.deepEqual(builder?.workflow, { kind: "builder", workflowId: "wf" });
  assert.equal(builder?.appendSystemPrompt?.length, 1);

  write(custom("pi-web:workflow-builder", { version: 1, workflowId: "wf" }), custom("pi-web:side", { version: 1, parentSessionId: "p", tools: ["read"] }, "b"));
  assert.equal((await sessionRelation(file))?.kind, "side");
});
