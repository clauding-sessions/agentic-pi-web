// Settings › Models on the fake pi (available: alpha/deep-2, zeta/fast-1):
// the switches and defaults as written to pi's settings.json, project
// settings that shadow them, the catalog refresh, the models.json editor,
// models.dev presets, discovery and the model test. The real pi: models-settings.integration.test.ts.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ChosenFolders } from "@pi2web/files";
import type { PiCliOptions } from "@pi2web/server";
import { fakePiTestApp } from "@pi2web/server/testing";
import { createSettingsModule } from "./index.ts";

type T = { after(fn: () => unknown): void };
type Cli = (args: readonly string[], options: PiCliOptions) => Promise<{ code: number; stdout: string; stderr: string }>;

async function setup(t: T, options: { cli?: Cli; fetch?: typeof fetch } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-models-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, "project");
  mkdirSync(project);
  const agentDir = join(base, "agent");
  mkdirSync(agentDir);
  const stateDir = join(base, "state");
  await ChosenFolders.at(stateDir).add(project);
  const module = createSettingsModule(options.fetch ? { fetch: options.fetch } : {});
  const { call, processes } = fakePiTestApp([module], { P2W_STATE_DIR: stateDir, PI_CODING_AGENT_DIR: agentDir, HOME: base }, "/usr/bin/pi", {
    runCli: options.cli ?? (async () => ({ code: 0, stdout: "", stderr: "" })),
  });
  t.after(() => processes.closeAll());
  const json = async (res: Response | Promise<Response>) => {
    const r = await res;
    return { status: r.status, body: (await r.json()) as any };
  };
  const settings = () => JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
  return { base, project, agentDir, call, processes, json, settings };
}

test("the switches: every model on until one is switched off; the edit is minimal and the last model stays", async (t) => {
  const { agentDir, call, json, settings } = await setup(t);
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { alpha: { name: "Alpha AI", baseUrl: "http://a/v1", models: [{ id: "deep-2" }] } } }));
  const view = await json(call("/api/models/enabled"));
  assert.equal(view.status, 200);
  assert.deepEqual(
    view.body.providers.map((p: any) => [p.id, p.name, p.kind, p.enabledCount]),
    [["alpha", "Alpha AI", "custom", 1], ["zeta", "zeta", "builtin", 1]],
  );
  assert.deepEqual([view.body.allEnabled, view.body.editable, view.body.scope, view.body.settingsPath], [true, true, "global", join(agentDir, "settings.json")]);

  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ theme: "dark" }));
  const off = await json(call("/api/models/enabled", { op: "models", refs: ["zeta/fast-1"], enabled: false }, "PUT"));
  assert.equal(off.status, 200);
  assert.deepEqual(settings(), { theme: "dark", enabledModels: ["alpha/*"] });
  assert.deepEqual([off.body.enabledTotal, off.body.availableTotal], [1, 2]);

  const last = await json(call("/api/models/enabled", { op: "models", refs: ["alpha/deep-2"], enabled: false }, "PUT"));
  assert.deepEqual(last, { status: 409, body: { error: "At least one model must stay enabled", reason: "last-model" } });

  const on = await json(call("/api/models/enabled", { op: "provider", provider: "zeta", enabled: true }, "PUT"));
  assert.equal(on.body.allEnabled, true);
  assert.deepEqual(settings(), { theme: "dark" }, "a list that narrows nothing is dropped, as in pi");
  assert.equal((await call("/api/models/enabled", { op: "models", enabled: "yes", refs: [] }, "PUT")).status, 400);
});

test("a trusted project's enabledModels shadows the global one: shown, not written", async (t) => {
  const { project, agentDir, call, json } = await setup(t);
  mkdirSync(join(project, ".pi"));
  writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ enabledModels: ["zeta/*"], defaultModel: "fast-1" }));
  const cwd = encodeURIComponent(project);
  // Untrusted: pi ignores the project's settings, so does the panel.
  assert.equal((await json(call(`/api/models/enabled?cwd=${cwd}`))).body.scope, "global");
  writeFileSync(join(agentDir, "trust.json"), JSON.stringify({ [project]: true }));
  const view = await json(call(`/api/models/enabled?cwd=${cwd}`));
  assert.deepEqual([view.body.scope, view.body.editable, view.body.enabledTotal], ["project", false, 1]);
  const put = await json(call("/api/models/enabled", { cwd: project, op: "clear" }, "PUT"));
  assert.deepEqual(put, { status: 409, body: { error: "Project settings override enabledModels", reason: "project-scope" } });
  const star = await json(call("/api/models/default", { cwd: project, provider: "zeta", modelId: "fast-1" }, "PUT"));
  assert.equal(star.status, 409);
  assert.deepEqual([star.body.reason, star.body.keys], ["project-scope", ["defaultModel"]]);
  // A folder outside the file scope is refused before anything is read.
  assert.equal((await call(`/api/models/enabled?cwd=${encodeURIComponent(agentDir)}`)).status, 403);
});

test("the defaults: only a model the selector offers, written as pi's Ctrl+S writes them", async (t) => {
  const { agentDir, call, json, settings } = await setup(t);
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ enabledModels: ["alpha/*"] }));
  assert.deepEqual(await json(call("/api/models/default", { provider: "zeta", modelId: "fast-1" }, "PUT")), { status: 404, body: { error: "Model not available: zeta/fast-1" } });
  const saved = await json(call("/api/models/default", { provider: "alpha", modelId: "deep-2", thinkingLevel: "high" }, "PUT"));
  assert.deepEqual(saved.body, { ok: true, defaultModel: { provider: "alpha", modelId: "deep-2" }, defaultThinkingLevel: "high" });
  assert.deepEqual(settings(), { enabledModels: ["alpha/*"], defaultProvider: "alpha", defaultModel: "deep-2", defaultThinkingLevel: "high" });
  assert.equal((await call("/api/models/default", { thinkingLevel: "huge" }, "PUT")).status, 400);
  assert.equal((await call("/api/models/default", { provider: "alpha" }, "PUT")).status, 400);
});

test("the catalog refresh runs pi's own command once for presses at once, and not offline", async (t) => {
  const runs: string[][] = [];
  const { call, json } = await setup(t, {
    cli: async (args) => {
      runs.push([...args]);
      await new Promise((r) => setTimeout(r, 50));
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  const [a, b] = await Promise.all([json(call("/api/models/refresh", {})), json(call("/api/models/refresh", { provider: "zeta" }))]);
  assert.deepEqual([a.body, b.body], [{ completed: true, changed: false }, { completed: true, changed: false }]);
  assert.deepEqual(runs, [["update", "--models"]]);
  process.env.PI_OFFLINE = "1";
  t.after(() => delete process.env.PI_OFFLINE);
  assert.deepEqual((await json(call("/api/models/refresh", {}))).body, { completed: false, changed: false, reason: "offline" });
  assert.equal(runs.length, 1);
});

test("models.json: read leniently, saved checked; a file pi cannot read is never replaced", async (t) => {
  const { agentDir, call, json } = await setup(t);
  assert.deepEqual((await json(call("/api/models-config"))).body, { providers: {} });
  const saved = await json(call("/api/models-config", { providers: { relay: { baseUrl: "http://r/v1", api: "openai-completions", apiKey: "K", models: [{ id: "a" }] } } }, "PUT"));
  assert.deepEqual(saved, { status: 200, body: { success: true } });
  assert.equal(JSON.parse(readFileSync(join(agentDir, "models.json"), "utf8")).providers.relay.apiKey, "K");
  const stub = await json(call("/api/models-config", { providers: { "new-provider": { api: "openai-completions" } } }, "PUT"));
  assert.equal(stub.status, 400);
  writeFileSync(join(agentDir, "models.json"), "{ nope");
  assert.equal((await call("/api/models-config")).status, 422);
  assert.equal((await call("/api/models-config", { providers: {} }, "PUT")).status, 409);
  assert.equal(readFileSync(join(agentDir, "models.json"), "utf8"), "{ nope");
});

test("models.dev presets: fetched once an hour, an unreachable catalog is a short 502", async (t) => {
  let fetches = 0;
  const catalog = { openai: { name: "OpenAI", api: "https://api.openai.com/v1", models: { "gpt-x": { id: "gpt-x", name: "GPT X", cost: { input: 1, output: 2 }, limit: { context: 1000, output: 100 } } } } };
  const ok = await setup(t, {
    fetch: (async () => {
      fetches++;
      return new Response(JSON.stringify(catalog));
    }) as typeof fetch,
  });
  const first = await ok.json(ok.call("/api/models-config/catalog?q=gpt-x&provider=openai"));
  assert.deepEqual(first.body.models.map((m: any) => m.key), ["openai/gpt-x"]);
  assert.equal(first.body.recommendation.price.status, "reliable");
  await ok.call("/api/models-config/catalog?q=gpt");
  assert.equal(fetches, 1);
  const down = await setup(t, { fetch: (async () => { throw new Error("getaddrinfo ENOTFOUND models.dev"); }) as typeof fetch });
  assert.deepEqual(await down.json(down.call("/api/models-config/catalog")), { status: 502, body: { error: "The models.dev catalog could not be loaded" } });
});

test("discovery: pi resolves the key, the list is asked without following redirects", async (t) => {
  const asked: { url: string; init: RequestInit | undefined }[] = [];
  const { call, json } = await setup(t, {
    cli: async (args, options) => {
      assert.deepEqual(args, ["auth", "print-api-key", "--provider", "relay"]);
      // The draft alone, in a private agent dir.
      const draft = JSON.parse(readFileSync(join(options.env!.PI_CODING_AGENT_DIR!, "models.json"), "utf8"));
      assert.equal(draft.providers.relay.apiKey, "RELAY_KEY");
      return { code: 0, stdout: "sk-resolved\n", stderr: "" };
    },
    fetch: (async (url: string | URL, init?: RequestInit) => {
      asked.push({ url: String(url), init });
      return String(url).includes("moved")
        ? new Response(null, { status: 302, headers: { location: "https://elsewhere/" } })
        : new Response(JSON.stringify({ data: [{ id: "m-1" }, { id: "m-2" }] }));
    }) as typeof fetch,
  });
  const found = await json(call("/api/models-config/discover", { providerName: "relay", provider: { baseUrl: "https://relay.test/v1", apiKey: "RELAY_KEY" } }));
  assert.equal(found.status, 200);
  assert.deepEqual(found.body.models.map((m: any) => m.id), ["m-1", "m-2"]);
  assert.equal(asked[0]?.url, "https://relay.test/v1/models");
  assert.equal(asked[0]?.init?.redirect, "manual");
  assert.equal(new Headers(asked[0]?.init?.headers).get("authorization"), "Bearer sk-resolved");
  const moved = await json(call("/api/models-config/discover", { providerName: "relay", provider: { baseUrl: "https://moved.test/v1", apiKey: "RELAY_KEY" } }));
  assert.equal(moved.status, 502);
  const noUrl = await json(call("/api/models-config/discover", { providerName: "unknown", provider: {} }));
  assert.deepEqual(noUrl, { status: 400, body: { error: "Base URL is required" } });
  assert.equal((await call("/api/models-config/discover", { providerName: "--evil", provider: {} })).status, 400);
});

test("the model test: one request through pi, the answer named by pi's own events", async (t) => {
  const events = (model: string, stopReason = "stop", extra = {}) =>
    [{ type: "agent_start" }, { type: "message_end", message: { role: "assistant", provider: "relay", model, stopReason, content: [{ type: "text", text: "OK" }], ...extra } }]
      .map((e) => JSON.stringify(e))
      .join("\n");
  let reply = events("a");
  const { call, json } = await setup(t, {
    cli: async (args, options) => {
      assert.equal(options.input, "Reply with OK only.");
      assert.ok(args.includes("--no-tools") && args.includes("--no-extensions") && args.includes("--no-session"));
      assert.deepEqual(args.slice(-4), ["--provider", "relay", "--model", "a"]);
      return { code: 0, stdout: reply, stderr: "" };
    },
  });
  const body = { providerName: "relay", provider: { baseUrl: "http://r/v1", apiKey: "K" }, model: { id: "a" } };
  const ok = await json(call("/api/models-config/test", body));
  assert.deepEqual([ok.body.ok, ok.body.responseText], [true, "OK"]);
  reply = events("a", "error", { errorMessage: "401 Unauthorized" });
  assert.deepEqual([(await json(call("/api/models-config/test", body))).body.error], ["401 Unauthorized"]);
  reply = events("fallback-model");
  assert.equal((await json(call("/api/models-config/test", body))).body.error, "Model not found: relay/a");
  assert.equal((await call("/api/models-config/test", { ...body, model: { id: "-x" } })).status, 400);
});
