// [agentic-fork] P3b acceptance in the UI (docs/specs/workflows/13-testing.md A3b.2, A3b.3) against a dev
// server started on the agent dir of agents-setup.mjs, whose faux model scripts the builder:
//   PI_CODING_AGENT_DIR=$(node e2e/workflows/agents-setup.mjs) npm run dev
//   node e2e/workflows/builder.mjs
// The prompt field of an empty workflow, the builder panel with the chat, the preview with badges,
// review one by one, accept as one undo step, discard, the conflict after a save elsewhere, the
// dry run (no agent session, no cost), the sidebar's "Workflow runs"; themes and a phone.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { THEME_OPTIONS } from "../../lib/theme.ts";

const base = process.env.E2E_BASE_URL || "http://127.0.0.1:30141";
const artifacts = fileURLToPath(new URL("../../test-results/workflows/", import.meta.url));
await mkdir(artifacts, { recursive: true });
const themes = THEME_OPTIONS.map(({ id }) => id).filter((id) => id !== "auto");

async function api(path, init = {}) {
  const response = await fetch(`${base}${path}`, { ...init, headers: { "content-type": "application/json", ...(init.headers ?? {}) } });
  const body = response.status === 204 ? null : await response.json();
  assert.ok(response.ok, `${init.method ?? "GET"} ${path}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

const browser = await chromium.launch();
const errors = [];
const watch = (page) => {
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/Failed to load resource/.test(message.text())) errors.push(message.text());
  });
};
const nodeNames = async (id) => (await api(`/api/workflows/${id}`)).workflow.nodes.map((node) => node.name);

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US", reducedMotion: "reduce" });
  const page = await context.newPage();
  watch(page);
  await page.goto(`${base}/workflows`);
  await page.getByRole("button", { name: "Create workflow" }).first().click();
  await page.waitForURL(/\/workflows\/[A-Za-z0-9_-]{8,}$/);
  const id = page.url().split("/").pop();

  // The empty canvas offers the prompt field; sending opens the panel and starts the builder.
  const prompt = page.locator(".wf-empty-builder textarea");
  await prompt.fill("Build a greeting workflow");
  await prompt.press("Enter");
  const panel = page.getByRole("complementary", { name: "Build with pi" });
  await panel.waitFor();
  const bar = page.getByRole("region", { name: "Proposal" });
  await bar.getByText("A manual start, a Greeting field and a Done step.").waitFor({ timeout: 30_000 });
  await page.locator(".wf-node.is-preview-added").nth(2).waitFor();
  assert.equal(await page.locator(".wf-preview-badge.is-added").count() >= 3, true);
  await panel.getByText("BUILDER DONE").first().waitFor({ timeout: 30_000 });
  await page.screenshot({ path: `${artifacts}/a3b-preview.png` });
  // Nothing was saved by the builder.
  assert.deepEqual(await nodeNames(id), []);

  // The builder's test run was a dry run in mode builder_test.
  const { items: runs } = await api(`/api/workflows/executions?workflowId=${id}`);
  assert.ok(runs.some((run) => run.mode === "builder_test" && run.status === "success"), JSON.stringify(runs.map((run) => run.mode)));

  // Review one by one: only Start and Greeting.
  await bar.getByRole("button", { name: "Review one by one" }).click();
  await bar.getByRole("checkbox").nth(2).uncheck();
  await bar.getByRole("button", { name: "Accept 2" }).click();
  await bar.waitFor({ state: "detached" });
  assert.deepEqual((await nodeNames(id)).sort(), ["Greeting", "Start"]);
  const versions = (await api(`/api/workflows/${id}/versions`)).items;
  assert.equal(versions[0].source, "builder");
  // One undo step takes the whole acceptance back.
  await page.locator(".wf-canvas-host").click({ position: { x: 600, y: 700 } });
  await page.keyboard.press("Control+z");
  await page.locator(".wf-node").first().waitFor({ state: "detached" });
  await page.keyboard.press("Control+Shift+z");
  await page.locator(".wf-node").nth(1).waitFor();

  // A second proposal, discarded: the canvas is as before.
  const composer = panel.locator("textarea").first();
  await composer.fill("Propose it again");
  await composer.press("Enter");
  await bar.waitFor({ timeout: 30_000 });
  await bar.getByRole("button", { name: "Discard" }).click();
  await bar.waitFor({ state: "detached" });
  assert.equal(await page.locator(".wf-node").count(), 2);

  // A conflict: the workflow is saved elsewhere while a proposal is open.
  await composer.fill("conflict please");
  await composer.press("Enter");
  await bar.waitFor({ timeout: 30_000 });
  const saved = (await api(`/api/workflows/${id}`)).workflow;
  await api(`/api/workflows/${id}`, { method: "PUT", body: JSON.stringify({ workflow: { ...saved, name: "Saved elsewhere" }, versionId: saved.versionId }) });
  await bar.getByRole("button", { name: "Accept" }).click();
  await page.getByText("The workflow was changed in the meantime; pi proposes again.").waitFor();
  // The builder was told and proposes again.
  await bar.waitFor({ timeout: 30_000 });
  await bar.getByRole("button", { name: "Discard" }).click();
  await page.screenshot({ path: `${artifacts}/a3b-panel.png` });

  // The chat sidebar folds the builder session into the project's "Workflow runs".
  const { sessionId } = await api(`/api/workflows/${id}/builder`);
  assert.ok(sessionId);
  const chat = await context.newPage();
  watch(chat);
  await chat.goto(`${base}/?session=${encodeURIComponent(sessionId)}`);
  await chat.locator(".session-tree-workflow-runs").first().waitFor({ timeout: 30_000 });
  await chat.locator(".workflow-origin").getByText("Builds a workflow with pi.").waitFor({ timeout: 30_000 });
  await chat.screenshot({ path: `${artifacts}/a3b-sidebar.png` });
  await chat.close();

  // ---- themes and phone: the panel and a preview --------------------------------------------
  await composer.fill("Propose it again");
  await composer.press("Enter");
  await bar.waitFor({ timeout: 30_000 });
  for (const [width, height, label] of [[1440, 900, "desktop"], [390, 844, "phone"]]) {
    for (const theme of themes) {
      const themed = await browser.newContext({ viewport: { width, height }, locale: "en-US", reducedMotion: "reduce", ...(label === "phone" ? { isMobile: true, hasTouch: true } : {}) });
      await themed.addInitScript((value) => localStorage.setItem("pi-theme", value), theme);
      const view = await themed.newPage();
      watch(view);
      await view.goto(`${base}/workflows/${id}`);
      await view.getByRole("region", { name: "Proposal" }).waitFor();
      if (label === "desktop") await view.getByRole("complementary", { name: "Build with pi" }).waitFor();
      const overflow = await view.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 0, `${label} ${theme}: horizontal scroll ${overflow}px`);
      await view.screenshot({ path: `${artifacts}/a3b-${label}-${theme}.png` });
      await themed.close();
    }
  }
  await bar.getByRole("button", { name: "Discard" }).click();
  assert.deepEqual(errors, []);
  console.log(`workflows builder e2e: ok (${themes.length} themes × desktop and phone, screenshots in test-results/workflows)`);
} finally {
  await browser.close();
}
