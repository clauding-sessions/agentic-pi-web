// [agentic-fork] P1 editor acceptance (docs/specs/workflows/13-testing.md §4, A1.1–A1.4).
// Run against an existing dev server: node e2e/workflows/editor.mjs
// A1.1 builds Manual Trigger → Edit Fields → If in the UI and checks the output views;
// A1.2 rename with references, copy/paste, undo/redo, delete, tidy up, sticky, shortcut help;
// A1.3 the execution list and the read-only execution canvas, live;
// A1.4 list, editor and executions in all 13 themes and on a phone, as screenshots.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { THEME_OPTIONS } from "../../lib/theme.ts";

const base = process.env.E2E_BASE_URL || "http://127.0.0.1:30141";
const artifacts = fileURLToPath(new URL("../../test-results/workflows/", import.meta.url));
await mkdir(artifacts, { recursive: true });
const themes = THEME_OPTIONS.map(({ id }) => id).filter((id) => id !== "auto");
assert.equal(themes.length, 13);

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

try {
  // ---- A1.1 build in the UI -------------------------------------------------------------
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US", reducedMotion: "reduce" });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  const page = await context.newPage();
  watch(page);
  await page.goto(`${base}/workflows`);
  await page.getByRole("button", { name: "Create workflow" }).first().click();
  await page.waitForURL(/\/workflows\/[A-Za-z0-9_-]{8,}$/);
  const id = page.url().split("/").pop();
  await page.getByRole("button", { name: "Add first step…" }).click();
  await page.getByRole("option", { name: /Manual Trigger/ }).waitFor();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".wf-port-add").first().click();
  await page.locator(".wf-creator input").fill("edit");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Add field" }).click();
  await page.getByLabel("Name", { exact: true }).last().fill("greeting");
  await page.getByLabel("Value", { exact: true }).last().fill("hello");
  await page.keyboard.press("Escape");
  await page.locator(".wf-port-add").first().click();
  await page.locator(".wf-creator input").fill("if");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Add condition" }).click();
  await page.getByLabel("value1").fill("{{ $json.greeting }}");
  await page.getByLabel("value2").fill("hello");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+s");
  await page.getByRole("button", { name: "Saved" }).waitFor();
  const saved = (await api(`/api/workflows/${id}`)).workflow;
  assert.deepEqual(saved.nodes.map((node) => node.type), ["pi.manualTrigger", "core.set", "core.if"]);
  assert.equal(saved.connections["Manual Trigger"].main[0][0].node, "Edit Fields");
  assert.equal(saved.connections["Edit Fields"].main[0][0].node, "If");

  await page.keyboard.press("Control+Enter");
  await page.getByRole("button", { name: "Succeeded" }).waitFor({ timeout: 30_000 });
  await page.locator(".react-flow__node").nth(2).dblclick();
  const output = page.locator(".wf-ndv-output");
  await output.getByRole("tab", { name: /true \(1\)/ }).waitFor();
  await output.getByRole("tab", { name: "Table" }).click();
  assert.equal(await output.locator("td").nth(1).textContent(), "hello");
  await output.getByRole("tab", { name: "JSON" }).click();
  assert.match(await output.locator(".wf-json").textContent(), /"greeting": "hello"/);
  await output.getByRole("tab", { name: "Schema" }).click();
  await output.locator(".wf-schema-key", { hasText: "greeting" }).waitFor();
  await page.screenshot({ path: `${artifacts}/a1-1-ndv.png` });
  await page.keyboard.press("Escape");

  // ---- A1.2 editing ----------------------------------------------------------------------
  const names = () => page.locator(".wf-node-label").allTextContents();
  await page.locator(".react-flow__node").nth(1).click();
  await page.keyboard.press("F2");
  await page.locator(".wf-dialog input").fill("Prepare");
  await page.keyboard.press("Enter");
  assert.deepEqual(await names(), ["Manual Trigger", "Prepare", "If"]);
  await page.keyboard.press("Control+c");
  await page.mouse.move(700, 250);
  await page.keyboard.press("Control+v");
  assert.deepEqual(await names(), ["Manual Trigger", "Prepare", "If", "Prepare1"]);
  await page.keyboard.press("Control+z");
  assert.deepEqual(await names(), ["Manual Trigger", "Prepare", "If"]);
  await page.keyboard.press("Control+Shift+z");
  assert.equal((await names()).length, 4);
  await page.keyboard.press("Delete");
  assert.equal((await names()).length, 3);
  await page.keyboard.press("Shift+Alt+t");
  await page.keyboard.press("Shift+s");
  await page.locator(".wf-sticky").waitFor();
  await page.keyboard.press("Shift+?");
  await page.locator(".wf-help").waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+s");
  await page.getByRole("button", { name: "Saved" }).waitFor();
  const edited = (await api(`/api/workflows/${id}`)).workflow;
  assert.deepEqual(edited.nodes.map((node) => node.name).sort(), ["If", "Manual Trigger", "Prepare", "Sticky Note"]);
  assert.equal(edited.connections.Prepare.main[0][0].node, "If");
  const xs = ["Manual Trigger", "Prepare", "If"].map((name) => edited.nodes.find((node) => node.name === name).position[0]);
  assert.ok(xs[0] < xs[1] && xs[1] < xs[2], "tidy up keeps the chain left to right");

  // ---- A1.3 executions, live ------------------------------------------------------------
  await page.getByRole("tab", { name: "Executions" }).click();
  await page.locator(".wf-exec-item").first().waitFor();
  const before = await page.locator(".wf-exec-item").count();
  await api(`/api/workflows/${id}/run`, { method: "POST", body: "{}" });
  await page.waitForFunction((count) => document.querySelectorAll(".wf-exec-item").length > count, before, { timeout: 15_000 });
  await page.locator(".wf-exec-item").first().click();
  await page.locator(".wf-exec-detail .react-flow__node").first().waitFor();
  assert.equal(await page.locator(".wf-exec-detail .wf-edge-count").first().textContent(), "1 item");
  await page.locator(".wf-exec-detail .react-flow__node").nth(1).click();
  await page.locator(".wf-ndv-output").waitFor();
  assert.notEqual(await page.locator(".wf-ndv-params input").first().getAttribute("readonly"), null, "the execution's NDV is read-only");
  await page.keyboard.press("Escape");
  await page.screenshot({ path: `${artifacts}/a1-3-execution.png` });

  // ---- A1.4 themes and phone -------------------------------------------------------------
  for (const [width, height, label] of [[1440, 900, "desktop"], [390, 844, "phone"]]) {
    for (const theme of themes) {
      const themed = await browser.newContext({ viewport: { width, height }, locale: "en-US", reducedMotion: "reduce", ...(label === "phone" ? { isMobile: true, hasTouch: true } : {}) });
      await themed.addInitScript((value) => localStorage.setItem("pi-theme", value), theme);
      const view = await themed.newPage();
      watch(view);
      const shots = label === "phone"
        ? [["list", "/workflows"], ["executions", "/workflows/executions"], ["editor", `/workflows/${id}`]]
        : [["list", "/workflows"], ["editor", `/workflows/${id}`], ["executions", `/workflows/${id}/executions`]];
      for (const [name, path] of shots) {
        await view.goto(`${base}${path}`);
        await view.locator(name === "editor" ? ".react-flow__node" : name === "list" ? ".wf-row-item" : ".wf-status").first().waitFor();
        assert.equal(await view.evaluate(() => document.documentElement.dataset.theme), theme);
        const overflow = await view.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(overflow <= 0, `${label} ${theme} ${name}: horizontal scroll ${overflow}px`);
        await view.screenshot({ path: `${artifacts}/a1-4-${label}-${theme}-${name}.png` });
      }
      await themed.close();
    }
  }
  assert.deepEqual(errors, []);
  console.log(`workflows editor e2e: ok (${themes.length} themes × desktop and phone, screenshots in test-results/workflows)`);
} finally {
  await browser.close();
}
