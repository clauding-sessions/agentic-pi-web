// T12.4/7 (skipped without pi): before a session runs on a remote PC, the
// model selector lists the models that session will have. A PC on its own
// logins lists its own (`models.list`: a short pi on the PC, no key in the
// answer), with pi's settings there; a PC on the orchestrator's models gets
// the offer and its default.
import assert from "node:assert/strict";
import { test } from "node:test";
import { remotePath } from "@pi2web/shared/remote-ids";
import { skipWithoutPi } from "@pi2web/server/testing";
import { pcModelList } from "./pc-model-list.ts";
import { remoteRig } from "./runner.test-support.ts";

test("a PC on its own logins lists its models and pi's start there; one on the orchestrator's models gets the offer", { skip: skipWithoutPi }, async (t) => {
  const rig = await remoteRig();
  t.after(() => rig.close());
  const cwd = remotePath(rig.deviceId, rig.project);

  const own = await pcModelList({ connections: rig.connections }, cwd);
  assert.deepEqual(own?.models.map((m) => `${m.provider}/${m.id}`), ["mock/mock-1", "mock/mock-think"]);
  assert.equal(own?.models.find((m) => m.id === "mock-think")?.reasoning, true);
  assert.deepEqual(own?.settings, { defaultProvider: "mock", defaultModel: "mock-1" });
  const wire = JSON.stringify(await rig.connections.control(rig.deviceId).request("models.list", {}, 40_000));
  for (const secret of ["mock-key", rig.llm.baseUrl, "openai-completions"]) assert.ok(!wire.includes(secret), secret);

  const offer = { providers: [{ id: "lent", models: [{ id: "big", name: "Big", reasoning: false, input: ["text" as const], cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100 }] }] };
  const lent = await pcModelList({ connections: rig.connections, models: async () => ({ offer, defaultModel: { provider: "lent", modelId: "big" } }) }, cwd);
  assert.deepEqual(lent, { models: [{ id: "big", provider: "lent", name: "Big", reasoning: false, input: ["text"] }], settings: { defaultProvider: "lent", defaultModel: "big" } });

  assert.equal(await pcModelList({ connections: rig.connections }, "/home/somewhere"), undefined);
});
