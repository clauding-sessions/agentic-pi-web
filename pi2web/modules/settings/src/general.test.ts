// Settings › General on pi's settings.json and Pi2Web's own files (Pi Web's
// http-proxy, notices, tools/settings, subagents/settings and app-update
// route tests, taken over): what is written, what is refused, and that the
// update check asks about Pi2Web's own package only once it is published.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakePiTestApp } from "@pi2web/server/testing";
import { checkAppUpdate, isNewerStableVersion } from "./services/app-update.ts";
import { builtinToolsOf, withBuiltinTools } from "./services/builtin-tools.ts";
import { createSettingsModule } from "./index.ts";

type T = { after(fn: () => unknown): void };

function setup(t: T) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-general-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const agentDir = join(base, "agent");
  mkdirSync(agentDir);
  const { call, processes } = fakePiTestApp([createSettingsModule()], { P2W_STATE_DIR: join(base, "state"), PI_CODING_AGENT_DIR: agentDir, HOME: base });
  t.after(() => processes.closeAll());
  const json = async (res: Response | Promise<Response>) => {
    const r = await res;
    return { status: r.status, body: (await r.json()) as any };
  };
  const settings = () => JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
  return { agentDir, call, json, settings };
}

test("http-proxy: pi's httpProxy, shown without credentials; a URL pi refuses is refused", async (t) => {
  const { call, json, settings } = setup(t);
  assert.deepEqual((await json(call("/api/http-proxy"))).body.enabled, false);
  const saved = await json(call("/api/http-proxy", { enabled: true, httpProxy: "http://user:pw@proxy.local:3128" }, "PUT"));
  assert.deepEqual([saved.body.enabled, saved.body.displayAddress], [true, "http://proxy.local:3128"]);
  assert.equal(settings().httpProxy, "http://user:pw@proxy.local:3128");
  assert.equal((await json(call("/api/http-proxy", { enabled: true, httpProxy: "http://proxy.local:3128/path" }, "PUT"))).body.reason, "invalid-proxy");
  assert.equal((await json(call("/api/http-proxy", { enabled: true, httpProxy: " " }, "PUT"))).body.reason, "proxy-required");
  await call("/api/http-proxy", { enabled: false }, "PUT");
  assert.equal("httpProxy" in settings(), false);
});

test("notices: one key at a time, after pi's migration of showCacheMissNotices", async (t) => {
  const { agentDir, call, json, settings } = setup(t);
  assert.deepEqual((await json(call("/api/notices"))).body.notices, { cacheMisses: false, cacheWarming: false, compactionCosts: false, reasoningDrops: false });
  // Off with no settings file is pi's default already: nothing is created.
  await call("/api/notices", { key: "cacheMisses", shown: false }, "PUT");
  assert.equal(existsSync(join(agentDir, "settings.json")), false);
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ showCacheMissNotices: true, theme: "dark" }));
  assert.equal((await json(call("/api/notices"))).body.notices.cacheWarming, true);
  const saved = await json(call("/api/notices", { key: "reasoningDrops", shown: false }, "PUT"));
  assert.deepEqual(saved.body.notices, { cacheMisses: true, cacheWarming: true, compactionCosts: true, reasoningDrops: false });
  assert.deepEqual(settings(), { theme: "dark", notices: { cacheMisses: true, cacheWarming: true, compactionCosts: true, reasoningDrops: false } });
  assert.equal((await call("/api/notices", { key: "other", shown: true }, "PUT")).status, 400);
});

test("tools/settings: built-in tools as minimal defaultTools edits, Code mode, its mode and budget", async (t) => {
  const { call, json, settings } = setup(t);
  const initial = await json(call("/api/tools/settings"));
  assert.deepEqual([initial.body.builtinTools, initial.body.codemode, initial.body.isWindows], [["read", "edit", "write", "bash"], "automatic", false]);
  await call("/api/tools/settings", { builtinTools: ["read", "grep", "bash"] }, "PUT");
  assert.deepEqual(settings().defaultTools, ["-edit", "-write", "+grep"]);
  const always = await json(call("/api/tools/settings", { codemode: "always" }, "PUT"));
  assert.equal(always.body.codemode, "always");
  assert.deepEqual(settings().defaultTools, ["-edit", "-write", "+grep", "+codemode"]);
  await call("/api/tools/settings", { codemodeMode: "only" }, "PUT");
  await call("/api/tools/settings", { codemodeInlineBudget: 500 }, "PUT");
  assert.deepEqual(settings().codemode, { mode: "only", inlineBudget: 500 });
  await call("/api/tools/settings", { codemodeMode: "on" }, "PUT");
  await call("/api/tools/settings", { codemodeInlineBudget: null }, "PUT");
  assert.equal("codemode" in settings(), false);
  assert.equal((await call("/api/tools/settings", { builtinTools: ["rm"] }, "PUT")).status, 400);
  assert.equal((await call("/api/tools/settings", { codemode: "always", codemodeMode: "on" }, "PUT")).status, 400);
  // Beside a plain name, the built-ins are plain names too; pi's defaults alone remove the key.
  assert.deepEqual(withBuiltinTools(["mytool"], ["read"]), ["read", "mytool"]);
  assert.equal(withBuiltinTools(undefined, ["read", "bash", "edit", "write"]), undefined);
  assert.deepEqual(builtinToolsOf(["read", "find"]), ["read", "find"]);
});

test("subagents/settings: the switch and the limit in agents/settings.json, 0600, other keys kept", async (t) => {
  const { agentDir, call, json } = setup(t);
  assert.deepEqual((await json(call("/api/subagents/settings"))).body, { enabled: false, maxConcurrent: 10 });
  mkdirSync(join(agentDir, "agents"));
  writeFileSync(join(agentDir, "agents", "settings.json"), JSON.stringify({ disabledBuiltIns: ["Scout"] }));
  assert.deepEqual((await json(call("/api/subagents/settings", { enabled: true, maxConcurrent: 4 }, "PUT"))).body, { enabled: true, maxConcurrent: 4 });
  const stored = JSON.parse(readFileSync(join(agentDir, "agents", "settings.json"), "utf8"));
  assert.deepEqual(stored, { disabledBuiltIns: ["Scout"], version: 1, builtInEnabled: true, maxConcurrent: 4 });
  assert.equal(statSync(join(agentDir, "agents", "settings.json")).mode & 0o777, 0o600);
  assert.equal((await call("/api/subagents/settings", { maxConcurrent: 99 }, "PUT")).status, 400);
  assert.equal((await call("/api/subagents/settings", {}, "PUT")).status, 400);
});

test("app-update: no request while Pi2Web is unpublished or offline; stable versions compare", async () => {
  let asked = 0;
  const fetcher = (async () => {
    asked++;
    return new Response(JSON.stringify({ version: "9.9.9" }));
  }) as typeof fetch;
  // This package is private until it is published (T11.2).
  assert.deepEqual(await checkAppUpdate("0.0.0", fetcher, {}), { currentVersion: "0.0.0", latestVersion: "0.0.0", updateAvailable: false, releaseUrl: "" });
  assert.equal(asked, 0);
  assert.equal(isNewerStableVersion("1.10.0", "1.9.9"), true);
  assert.equal(isNewerStableVersion("1.0.0-rc.1", "0.9.0"), false);
  assert.equal(isNewerStableVersion("1.0.0", "1.0.0"), false);
});
