// The orchestrator's models for remote PCs: what the offer carries (never a
// credential, header or URL), the choice per device, the usage per month and
// the monthly budget.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildOffer, LIMITS } from "@pi2web/remote-protocol";
import { ModelProxy } from "./model-proxy.ts";
import { ModelSettings } from "../models/model-settings.ts";

const dir = (t: { after(fn: () => void): void }) => {
  const path = mkdtempSync(join(tmpdir(), "p2w-models-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
};

const piModel = (provider: string, id: string, extra: Record<string, unknown> = {}) => ({
  id,
  provider,
  name: `${id} name`,
  api: "anthropic-messages",
  baseUrl: "https://internal.example/v1",
  headers: { "x-api-key": "sk-secret" },
  apiKey: "sk-secret",
  reasoning: true,
  input: ["text", "image"],
  cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  contextWindow: 200_000,
  maxTokens: 64_000,
  ...extra,
});

test("the offer carries what pi needs to list and size a model, never a key, header or URL", () => {
  const offer = buildOffer([
    piModel("anthropic", "claude-a", { thinkingLevelMap: { off: null, high: "high" } }),
    piModel("anthropic", "claude-b", { input: undefined, cost: undefined, name: "" }),
    piModel("openai", "gpt-x"),
    piModel("bad provider", "x"),
    piModel("openai", "no-limits", { contextWindow: undefined }),
  ] as never);
  assert.deepEqual(
    offer.providers.map((p) => [p.id, p.models.map((m) => m.id)]),
    [
      ["anthropic", ["claude-a", "claude-b"]],
      ["openai", ["gpt-x"]],
    ],
  );
  const text = JSON.stringify(offer);
  for (const secret of ["sk-secret", "internal.example", "headers", "baseUrl", "apiKey", "anthropic-messages"]) assert.ok(!text.includes(secret), secret);
  const b = offer.providers[0]!.models[1]!;
  assert.deepEqual(b.input, ["text"]);
  assert.deepEqual(b.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  assert.equal(b.name, "claude-b");
  assert.deepEqual(offer.providers[0]!.models[0]!.thinkingLevelMap, { off: null, high: "high" });
});

test("the offer is bounded", () => {
  const many = Array.from({ length: LIMITS.offeredModels + 50 }, (_, i) => piModel(`p${i % 150}`, `m${i}`));
  const offer = buildOffer(many as never);
  assert.equal(offer.providers.length, LIMITS.offeredProviders);
  assert.ok(offer.providers.reduce((n, p) => n + p.models.length, 0) <= LIMITS.offeredModels);
});

test("a device uses its own logins until it is switched; a damaged file lends nothing", (t) => {
  const path = dir(t);
  const settings = new ModelSettings(path);
  assert.equal(settings.mode("dev-1"), "own");
  settings.setMode("dev-1", "orchestrator");
  assert.equal(new ModelSettings(path).mode("dev-1"), "orchestrator");
  assert.equal(settings.mode("dev-2"), "own");
  settings.forget("dev-1");
  assert.equal(settings.mode("dev-1"), "own");
  writeFileSync(join(path, "models.json"), '{"version":1,"devices":{"dev-1":{"mode":"everything"}}}');
  assert.equal(settings.mode("dev-1"), "own");
});

test("usage adds up per device and month, and is written a moment later", (t) => {
  const path = dir(t);
  let now = new Date("2026-11-30T23:00:00Z");
  const settings = new ModelSettings(path, () => now);
  settings.record("dev-1", { input: 100, output: 20, cacheRead: 5, cacheWrite: 1, cost: { total: 0.5 } });
  now = new Date("2026-12-01T01:00:00Z");
  settings.record("dev-1", { input: 10, output: 2, cost: { total: 0.25 } });
  settings.record("dev-1", { input: -5, output: "x", cost: { total: Number.NaN } });
  settings.record("dev-2", undefined);
  const view = settings.view("dev-1");
  assert.deepEqual(view.month, { requests: 2, input: 10, output: 2, cacheRead: 0, cacheWrite: 0, cost: 0.25 });
  assert.deepEqual(view.total, { requests: 3, input: 110, output: 22, cacheRead: 5, cacheWrite: 1, cost: 0.75 });
  settings.flush();
  const saved = JSON.parse(readFileSync(join(path, "model-usage.json"), "utf8"));
  assert.equal(saved.devices["dev-1"]["2026-11"].cost, 0.5);
  assert.deepEqual(new ModelSettings(path, () => now).view("dev-2").month.requests, 1);
});

test("a budget per month: once the month's cost reaches it, the PC's next model request is refused", (t) => {
  const path = dir(t);
  let now = new Date("2026-12-05T10:00:00Z");
  const settings = new ModelSettings(path, () => now);
  settings.setMode("dev-1", "orchestrator");
  settings.setBudget("dev-1", 1);
  assert.equal(new ModelSettings(path).budget("dev-1"), 1);
  assert.throws(() => settings.setBudget("dev-1", -1));

  const proxy = new ModelProxy({ processes: {} as never, settings, agentDir: path, audit: () => undefined });
  const ask = () => {
    const answers: { type: string; reason?: string; message?: string }[] = [];
    const framed = { finish: (message: (typeof answers)[number]) => answers.push(message), send: (message: (typeof answers)[number]) => answers.push(message), maxFrameBytes: 0 };
    proxy.accept({ id: "dev-1" } as never, framed as never, 5, () => undefined, () => undefined);
    return answers[0];
  };
  settings.record("dev-1", { cost: { total: 0.6 } });
  assert.equal(settings.budgetReached("dev-1"), undefined);
  settings.record("dev-1", { cost: { total: 0.4 } });
  assert.equal(settings.budgetReached("dev-1"), 1);
  const refused = ask();
  assert.equal(refused?.type, "refuse");
  assert.equal(refused?.reason, "not_allowed");
  assert.match(refused?.message ?? "", /monthly budget of 1/);

  // A new month, or no budget, lets it call again; the budget stays when the PC goes back to its own logins.
  now = new Date("2027-01-01T00:00:00Z");
  assert.equal(settings.budgetReached("dev-1"), undefined);
  now = new Date("2026-12-31T23:59:00Z");
  settings.setBudget("dev-1", null);
  assert.equal(settings.budgetReached("dev-1"), undefined);
  settings.setBudget("dev-1", 2);
  settings.setMode("dev-1", "own");
  assert.equal(new ModelSettings(path).budget("dev-1"), 2);
  settings.forget("dev-1");
  assert.equal(new ModelSettings(path).budget("dev-1"), undefined);
  settings.flush();
});
