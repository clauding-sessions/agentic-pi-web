// [agentic-fork] P2 acceptance in the UI (docs/specs/workflows/13-testing.md §4, A2.2–A2.5).
// Run against an existing dev server: node e2e/workflows/triggers.mjs
// Credentials page; a Webhook workflow built in the editor with header auth, its test URL
// ("Listen for test event") and production URL; drag-mapping, autocomplete and preview of an
// expression; the Active switch in editor and list; the workflow settings dialog; the new pages
// in all 13 themes and on a phone. Scheduling, HMAC and the other triggers are unit-tested
// (lib/workflows/triggers/triggers.test.mjs); A2.5 is lib/workflows/proxy.test.mjs.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { THEME_OPTIONS } from "../../lib/theme.ts";

const base = process.env.E2E_BASE_URL || "http://127.0.0.1:30141";
const artifacts = fileURLToPath(new URL("../../test-results/workflows/", import.meta.url));
await mkdir(artifacts, { recursive: true });
const themes = THEME_OPTIONS.map(({ id }) => id).filter((id) => id !== "auto");
const suffix = Date.now().toString(36);
const closeNdv = (page) => page.locator(".wf-ndv-head").getByRole("button", { name: "Close" }).click();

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
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US", reducedMotion: "reduce" });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  const page = await context.newPage();
  watch(page);

  // ---- credentials page ------------------------------------------------------------------
  const credentialName = `Hook token ${suffix}`;
  await page.goto(`${base}/workflows/credentials`);
  await page.getByRole("button", { name: "Create credential" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Create credential" });
  await dialog.getByLabel("Name", { exact: true }).first().fill(credentialName);
  await dialog.getByLabel("Type").selectOption("httpHeaderAuth");
  await dialog.locator("[data-param=name] input").fill("X-Token");
  await dialog.locator("[data-param=value] input").fill(`token-${suffix}`);
  await dialog.getByRole("button", { name: "Save" }).click();
  await page.getByText(credentialName).waitFor();
  const credential = (await api("/api/workflows/credentials")).items.find((item) => item.name === credentialName);
  assert.ok(credential);
  const masked = await api(`/api/workflows/credentials/${credential.id}`);
  assert.equal(masked.data.value, "__secret__");
  await page.screenshot({ path: `${artifacts}/a2-credentials.png` });

  // ---- a webhook workflow in the editor -----------------------------------------------
  await page.goto(`${base}/workflows`);
  await page.getByRole("button", { name: "Create workflow" }).first().click();
  await page.waitForURL(/\/workflows\/[A-Za-z0-9_-]{8,}$/);
  const id = page.url().split("/").pop();
  await page.getByRole("button", { name: "Add first step…" }).click();
  await page.locator(".wf-creator input").fill("webhook");
  await page.getByRole("option", { name: /^Webhook/ }).first().waitFor();
  await page.keyboard.press("Enter");
  const ndv = page.getByRole("dialog", { name: /Webhook/ });
  await ndv.waitFor();
  const path = `e2e-${suffix}`;
  await ndv.locator("[data-param=path] input").fill(path);
  await ndv.locator("[data-param=authentication] select").selectOption("headerAuth");
  await ndv.getByLabel(/Header Auth credential/).selectOption({ label: credentialName });
  await ndv.locator(".wf-webhook-block").getByText(`/webhook-test/${path}`).waitFor();
  await ndv.getByRole("button", { name: "Listen for test event" }).click();
  await ndv.getByText(/Waiting for a call to the test URL/).waitFor();
  const testCall = await fetch(`${base}/webhook-test/${path}?n=1`, { method: "POST", headers: { "content-type": "application/json", "x-token": `token-${suffix}` }, body: JSON.stringify({ customer: { name: "Ada", city: "London" } }) });
  assert.equal(testCall.status, 200);
  await ndv.locator(".wf-ndv-output").getByText("customer").first().waitFor({ timeout: 30_000 });
  await page.screenshot({ path: `${artifacts}/a2-webhook-ndv.png` });
  // The production call below answers through Respond to Webhook.
  await ndv.locator("[data-param=responseMode] select").selectOption("responseNode");
  await closeNdv(page);

  // Edit Fields after the webhook: drag a field from INPUT, autocomplete, preview.
  await page.locator(".wf-port-add").first().click();
  await page.locator(".wf-creator input").fill("edit");
  await page.keyboard.press("Enter");
  const setNdv = page.getByRole("dialog", { name: /Edit Fields/ });
  await setNdv.waitFor();
  await setNdv.getByRole("button", { name: "Add field" }).click();
  await setNdv.getByLabel("Name", { exact: true }).last().fill("city");
  const valueInput = setNdv.getByLabel("Value", { exact: true }).last();
  const cityRow = setNdv.locator(".wf-ndv-input .wf-schema-row", { hasText: "city" }).first();
  await cityRow.waitFor();
  await cityRow.dragTo(valueInput);
  assert.equal(await valueInput.inputValue(), "{{ $json.body.customer.city }}");
  // Autocomplete and preview in a string parameter of the next node (Respond to Webhook): only the
  // Webhook has run (the test event), so the expression reads it by name.
  await closeNdv(page);
  await page.locator(".wf-port-add").first().click();
  await page.locator(".wf-creator input").fill("respond");
  await page.keyboard.press("Enter");
  const respond = page.getByRole("dialog", { name: /Respond to Webhook/ });
  await respond.waitFor();
  await respond.locator("[data-param=respondWith] select").selectOption("text");
  const text = respond.locator("[data-param=responseText] textarea");
  await text.fill("{{");
  const expression = respond.locator("[data-param=responseText] .wf-expression");
  await expression.waitFor();
  await expression.fill("{{ $('Webhook').item.json.body.customer.c");
  await respond.getByRole("option", { name: /city/ }).waitFor();
  await page.keyboard.press("Enter");
  assert.equal(await expression.inputValue(), "{{ $('Webhook').item.json.body.customer.city");
  await expression.fill("{{ $('Webhook').first().json.body.customer.name }}");
  await respond.locator(".wf-expr-preview").getByText("Ada").waitFor({ timeout: 10_000 });
  await page.screenshot({ path: `${artifacts}/a2-expression.png` });
  await closeNdv(page);

  // Settings dialog → draft → save; then activate from the header.
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Workflow settings" }).click();
  const settings = page.getByRole("dialog", { name: "Workflow settings" });
  await settings.getByLabel("Time zone").fill("Europe/Berlin");
  await settings.getByRole("radio", { name: "Never" }).click();
  await page.screenshot({ path: `${artifacts}/a2-settings.png` });
  await settings.getByRole("button", { name: "Apply" }).click();
  await page.keyboard.press("Control+s");
  await page.getByRole("button", { name: "Saved" }).waitFor();
  const saved = (await api(`/api/workflows/${id}`)).workflow;
  assert.equal(saved.settings.timezone, "Europe/Berlin");
  assert.equal(saved.settings.notify, "never");
  assert.equal(saved.nodes[0].credentials.httpHeaderAuth.id, credential.id);

  await page.locator(".wf-editor-head .wf-active .wf-switch input").click({ force: true });
  await page.locator(".wf-editor-head .wf-active.is-on").waitFor();
  const unauthorized = await fetch(`${base}/webhook/${path}`, { method: "POST" });
  assert.equal(unauthorized.status, 401);
  const production = await fetch(`${base}/webhook/${path}`, { method: "POST", headers: { "x-token": `token-${suffix}`, "content-type": "application/json" }, body: JSON.stringify({ customer: { name: "Grace", city: "NYC" } }) });
  assert.equal(production.status, 200);
  assert.equal(await production.text(), "Grace");
  const executions = await api(`/api/workflows/executions?workflowId=${id}`);
  assert.ok(executions.items.some((item) => item.mode === "webhook" && item.status === "success"));
  const detail = await api(`/api/workflows/executions/${executions.items.find((item) => item.mode === "webhook").id}?includeData=1`);
  assert.ok(!JSON.stringify(detail).includes(`token-${suffix}`), "the header token is stored in clear");

  // The list shows the switch on; switching it off there deactivates.
  await page.goto(`${base}/workflows`);
  const row = page.locator(".wf-row-item", { has: page.locator(`a[href="/workflows/${id}"]`) });
  await row.locator(".wf-active.is-on").waitFor();
  await page.screenshot({ path: `${artifacts}/a2-list.png` });
  await row.locator(".wf-active .wf-switch input").click({ force: true });
  await row.locator(".wf-active:not(.is-on)").waitFor();
  assert.equal((await fetch(`${base}/webhook/${path}`, { method: "POST", headers: { "x-token": `token-${suffix}` } })).status, 404);

  // Manual-only workflows cannot be activated: a toast with a link into the editor.
  const manual = await api("/api/workflows", { method: "POST", body: JSON.stringify({ name: `Manual ${suffix}`, workflow: { nodes: [{ id: "m", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} }] } }) });
  const manualId = (manual.workflow ?? manual).id;
  await page.reload();
  await page.locator(".wf-row-item", { has: page.locator(`a[href="/workflows/${manualId}"]`) }).locator(".wf-active .wf-switch input").click({ force: true });
  await page.locator(".wf-toast").getByRole("button", { name: "Open in editor" }).waitFor();

  // ---- themes and phone ----------------------------------------------------------------
  for (const [width, height, label] of [[1440, 900, "desktop"], [390, 844, "phone"]]) {
    for (const theme of themes) {
      const themed = await browser.newContext({ viewport: { width, height }, locale: "en-US", reducedMotion: "reduce", ...(label === "phone" ? { isMobile: true, hasTouch: true } : {}) });
      await themed.addInitScript((value) => localStorage.setItem("pi-theme", value), theme);
      const view = await themed.newPage();
      watch(view);
      for (const [name, target, ready] of [["credentials", "/workflows/credentials", ".wf-row-item"], ["list", "/workflows", ".wf-active"]]) {
        await view.goto(`${base}${target}`);
        await view.locator(ready).first().waitFor();
        const overflow = await view.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(overflow <= 0, `${label} ${theme} ${name}: horizontal scroll ${overflow}px`);
        await view.screenshot({ path: `${artifacts}/a2-${label}-${theme}-${name}.png` });
      }
      await themed.close();
    }
  }
  assert.deepEqual(errors, []);
  console.log(`workflows triggers e2e: ok (${themes.length} themes × desktop and phone, screenshots in test-results/workflows)`);
} finally {
  await browser.close();
}
