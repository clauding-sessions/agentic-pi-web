// Phase 6 in the real UI: Settings › Plugins lists an installed package with
// what it holds; Settings › MCP adds a server from a
// paste and tests it (pi connects it); Settings › General picks the model of
// automatic titles; Settings › Models saves a provider key through pi's own
// login (T6.2, the bridge). Skipped without pi, Playwright or a build.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { countUntil, skipE2e as skip, startUi, waitFor, type Ui } from "./e2e-support.ts";

const ECHO = fileURLToPath(new URL("../modules/settings/src/mcp/testing/echo-server.ts", import.meta.url));
let ui: Ui;

before(async () => {
  if (skip) return;
  ui = await startUi({ reply: () => ["ok"] });
  // The project becomes a folder to work in, as picking it in the UI makes it.
  await ui.api("/api/cwd/validate", { body: { cwd: ui.project } });
});

after(async () => {
  if (!skip) await ui.stop();
});

const openSettings = async (section: string) => {
  const { page, errors } = await ui.openComposer();
  await page.locator("button[aria-label='Settings']").first().click();
  await page.locator(`button:has-text("${section}")`).first().click();
  return { page, errors };
};

test("Settings › Plugins: an installed package and what it holds", { skip, timeout: 120_000 }, async () => {
  const pkg = join(ui.home, "demo-pkg");
  mkdirSync(join(pkg, "skills", "hello"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "demo-pkg", version: "1.0.0", description: "A demo package" }));
  writeFileSync(join(pkg, "skills", "hello", "SKILL.md"), "---\nname: hello\ndescription: Says hi\n---\nHi\n");
  const installed = await ui.api("/api/plugins", { body: { action: "install", source: pkg, cwd: ui.project } });
  assert.equal(installed.status, 200);
  const { page, errors } = await openSettings("Plugins");
  await waitFor(page, (t) => t.includes("demo-pkg") && t.includes("A demo package"), "the package with its description");
  await waitFor(page, (t) => /1 skill/i.test(t), "what it holds");
  assert.deepEqual(errors, []);
});

test("Settings › MCP: a pasted server is added and tested by pi", { skip, timeout: 120_000 }, async () => {
  const added = await ui.api("/api/mcp", { body: { action: "add", cwd: ui.project, scope: "global", text: JSON.stringify({ mcpServers: { echo: { command: "node", args: [ECHO] } } }) } });
  assert.equal(added.status, 200);
  const { page, errors } = await openSettings("MCP");
  await waitFor(page, (t) => t.includes("echo"), "the server listed");
  const tested = await ui.api("/api/mcp/test", { body: { scope: "global", name: "echo", cwd: ui.project } });
  assert.equal(((await tested.json()) as { result: { state: string } }).result.state, "connected");
  await page.reload();
  await page.locator("button[aria-label='Settings']").first().click();
  await page.locator('button:has-text("MCP")').first().click();
  await waitFor(page, (t) => t.includes("echo") && /1 tool/i.test(t), "the test's tools shown");
  assert.deepEqual(errors, []);
});

test("Settings › General: the model of automatic titles", { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await openSettings("General");
  await countUntil(page, "#settings-title-model option", (n) => n > 1);
  const select = page.locator("#settings-title-model").first();
  const value = await page.locator("#settings-title-model option").nth(1).getAttribute("value");
  assert.ok(value);
  await select.selectOption(value);
  let saved: { model?: { provider: string; modelId: string } | null } = {};
  for (let i = 0; i < 100 && !saved.model; i++) {
    saved = (await (await ui.api("/api/sessions/title-settings")).json()) as typeof saved;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(`${saved.model?.provider}/${saved.model?.modelId}`, value);
  assert.deepEqual(errors, []);
});

test("Settings › Models: a provider's API key saved in the UI reaches pi's auth.json", { skip, timeout: 90_000 }, async () => {
  const { page, errors } = await ui.openComposer();
  await page.locator("button[aria-label='Settings']").first().click();
  // The composer has a "Models" button too: the section is the dialog's.
  await page.locator("[role=dialog][aria-label=Settings] button:has-text('Models')").first().click();
  await page.locator('button:has-text("Add provider")').first().click();
  await page.locator("input[placeholder='Search providers…']").first().fill("DeepSeek");
  await page.locator('button:has-text("DeepSeek")').first().click();
  await page.locator("input[placeholder='sk-…']").first().fill("sk-p2w-e2e");
  await page.locator('button:has-text("Save")').first().click();
  const authPath = join(ui.home, ".pi", "agent", "auth.json");
  let stored: Record<string, { key?: string }> = {};
  for (let i = 0; i < 200 && stored.deepseek?.key !== "sk-p2w-e2e"; i++) {
    if (existsSync(authPath)) stored = JSON.parse(readFileSync(authPath, "utf8")) as typeof stored;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(stored.deepseek?.key, "sk-p2w-e2e");
  await waitFor(page, (t) => t.includes("DeepSeek") && /Configured/i.test(t), "the provider shown as configured");
  assert.deepEqual(errors, []);
});
