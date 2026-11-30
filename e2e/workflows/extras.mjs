// [agentic-fork] P6 in the UI against a running dev server (any agent dir):
//   node e2e/workflows/extras.mjs
// Templates gallery → a workflow from a template; a hosted multi-page form filled in a browser
// (the Form page over its one-time URL, the completion); a hosted chat answering through its page;
// an evaluation over a dataset in the editor's Evaluations tab; the Insights dashboard; German;
// every theme on desktop and phone without horizontal scroll.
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

async function api(path, init = {}) {
  const response = await fetch(`${base}${path}`, { ...init, headers: { "content-type": "application/json", ...(init.headers ?? {}) } });
  const body = response.status === 204 ? null : await response.json();
  assert.ok(response.ok, `${init.method ?? "GET"} ${path}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}
const node = (name, type, parameters, position) => ({ id: name.replace(/\W/g, "_"), name, type, typeVersion: 1, position, parameters });
const link = (...names) => Object.fromEntries(names.slice(0, -1).map((name, index) => [name, { main: [[{ node: names[index + 1], type: "main", index: 0 }]] }]));
async function create(name, nodes, connections) {
  return (await api("/api/workflows", { method: "POST", body: JSON.stringify({ workflow: { name, nodes, connections } }) })).workflow;
}
async function activate(workflow) {
  const body = await api(`/api/workflows/${workflow.id}/activate`, { method: "POST", body: JSON.stringify({ active: true }) });
  assert.ok(body.activation.active, JSON.stringify(body));
  return (await api(`/api/workflows/${workflow.id}`)).workflow;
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
  const page = await context.newPage();
  watch(page);

  // ---- templates ----------------------------------------------------------------------------
  await page.goto(`${base}/workflows/templates`);
  await page.getByRole("heading", { name: "Templates" }).waitFor();
  await page.locator(".wf-template-card").first().waitFor();
  assert.ok(await page.locator(".wf-template-card").count() >= 7);
  await page.getByRole("radio", { name: "Forms" }).click();
  assert.equal(await page.locator(".wf-template-card").count(), 2);
  await page.screenshot({ path: `${artifacts}/a6-templates.png` });
  await page.locator(".wf-template-card").filter({ hasText: "Request form for an agent" }).getByRole("button", { name: "Use template" }).click();
  await page.waitForURL(/\/workflows\/[^/]+$/);
  await page.locator(".react-flow__node").filter({ hasText: "Request form" }).waitFor();
  const fromTemplate = (await api(`/api/workflows/${page.url().split("/").pop()}`)).workflow;
  assert.equal(fromTemplate.meta.templateId, "form-to-agent");
  assert.equal(fromTemplate.active, false);

  // ---- a hosted multi-page form in the browser ----------------------------------------------------
  const path = `e2e-feedback-${suffix}`;
  const form = await activate(await create(`P6 form ${suffix}`, [
    node("Form", "pi.formTrigger", { path, formTitle: "Feedback", formFields: { values: [
      { fieldLabel: "Name", fieldType: "text", requiredField: true },
      { fieldLabel: "Rating", fieldType: "dropdown", fieldOptions: "good\nbad", requiredField: true },
    ] } }, [0, 0]),
    node("Details", "core.form", { operation: "page", formTitle: "Anything else?", formFields: { values: [{ fieldLabel: "Comment", fieldType: "textarea" }] } }, [240, 0]),
    node("Done", "core.form", { operation: "completion", completionTitle: "Thanks!", completionMessage: "={{ $('Form').item.json.Name }} rated {{ $('Form').item.json.Rating }}: {{ $json.Comment }}" }, [480, 0]),
  ], link("Form", "Details", "Done")));
  // The node panel shows the hosted address.
  await page.goto(`${base}/workflows/${form.id}`);
  await page.locator(".react-flow__node").filter({ hasText: "Form" }).first().dblclick();
  await page.locator(".wf-webhook-block").getByText(`/form/${path}`).waitFor();
  await page.keyboard.press("Escape");

  const visitor = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "en-US" });
  const formPage = await visitor.newPage();
  watch(formPage);
  await formPage.goto(`${base}/form/${path}`);
  await formPage.getByRole("heading", { name: "Feedback" }).waitFor();
  await formPage.getByLabel("Name").fill("Ada");
  await formPage.getByLabel("Rating").selectOption("good");
  await formPage.screenshot({ path: `${artifacts}/a6-form-page1.png` });
  await formPage.getByRole("button", { name: "Submit" }).click();
  await formPage.getByRole("heading", { name: "Anything else?" }).waitFor();
  assert.match(formPage.url(), /\/form-waiting\//);
  await formPage.getByLabel("Comment").fill("Lovely");
  await formPage.getByRole("button", { name: "Submit" }).click();
  await formPage.getByRole("heading", { name: "Thanks!" }).waitFor();
  assert.match(await formPage.locator("body").innerText(), /Ada rated good: Lovely/);
  await formPage.screenshot({ path: `${artifacts}/a6-form-done.png` });
  const overflow = await formPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `form page scrolls sideways by ${overflow}px`);
  await visitor.close();

  // ---- a hosted chat ----------------------------------------------------------------------------
  const chat = await activate(await create(`P6 chat ${suffix}`, [
    node("Chat", "pi.chatTrigger", { title: "Echo bot", initialMessage: "Say something" }, [0, 0]),
    node("Answer", "core.set", { mode: "manual", assignments: { assignments: [{ id: "a", name: "text", type: "string", value: "=You said: {{ $json.chatInput }}" }] } }, [240, 0]),
  ], link("Chat", "Answer")));
  const chatPage = await context.newPage();
  watch(chatPage);
  await chatPage.goto(`${base}/chat/${chat.nodes[0].webhookId}`);
  await chatPage.getByText("Say something").waitFor();
  await chatPage.getByLabel("Type a message…").fill("hello there");
  await chatPage.keyboard.press("Enter");
  await chatPage.getByText("You said: hello there").waitFor();
  await chatPage.screenshot({ path: `${artifacts}/a6-chat.png` });
  await chatPage.close();

  // ---- evaluations ------------------------------------------------------------------------------
  const evaluation = await create(`P6 evaluation ${suffix}`, [
    node("Evaluation Trigger", "pi.evaluationTrigger", {}, [0, 0]),
    node("Answer", "core.set", { mode: "manual", assignments: { assignments: [{ id: "a", name: "text", type: "string", value: "={{ $json.a + $json.b }}" }] } }, [240, 0]),
    node("Score", "core.evaluation", { operation: "setMetrics", metrics: { values: [{ name: "correct", type: "exactMatch", actual: "={{ $json.text }}", expected: "={{ $('Evaluation Trigger').item.json.expected }}" }] } }, [480, 0]),
  ], link("Evaluation Trigger", "Answer", "Score"));
  await page.goto(`${base}/workflows/${evaluation.id}/evaluations`);
  await page.getByRole("heading", { name: "Test dataset" }).waitFor();
  await page.getByRole("textbox", { name: "Test dataset" }).fill(JSON.stringify([
    { input: { a: 1, b: 2 }, expected: "3" },
    { input: { a: 2, b: 2 }, expected: "4" },
    { input: { a: 2, b: 3 }, expected: "6" },
    { input: { a: 5, b: 5 }, expected: "10" },
  ]));
  await page.getByRole("button", { name: "Run evaluation" }).click();
  await page.locator(".wf-evaluations").getByText("Finished").first().waitFor({ timeout: 30_000 });
  await page.locator(".wf-evaluations td").getByText("0.75").first().waitFor();
  await page.locator("#wf-eval-detail").waitFor();
  assert.equal(await page.locator(".wf-evaluations section").last().locator("tbody tr").count(), 4, "one result per row");
  await page.screenshot({ path: `${artifacts}/a6-evaluations.png` });

  // ---- insights ---------------------------------------------------------------------------------
  await page.goto(`${base}/workflows/insights`);
  await page.getByRole("heading", { name: "Insights" }).waitFor();
  await page.locator(".wf-insight-tile").first().waitFor();
  await page.getByRole("radio", { name: "30 days" }).click();
  await page.locator(".wf-insight-chart svg").waitFor();
  const byWorkflow = page.locator(".wf-card").filter({ hasText: "By workflow" });
  const showAll = byWorkflow.getByRole("button", { name: /^Show all/ });
  if (await showAll.count()) await showAll.click();
  await byWorkflow.getByText(`P6 form ${suffix}`).waitFor();
  await page.screenshot({ path: `${artifacts}/a6-insights.png` });

  // ---- German, every theme, desktop and phone ------------------------------------------------------
  for (const [width, height, label] of [[1440, 900, "desktop"], [390, 844, "phone"]]) {
    for (const theme of themes) {
      const themed = await browser.newContext({ viewport: { width, height }, locale: "de-DE", reducedMotion: "reduce", ...(label === "phone" ? { isMobile: true, hasTouch: true } : {}) });
      await themed.addInitScript((value) => localStorage.setItem("pi-theme", value), theme);
      const view = await themed.newPage();
      watch(view);
      for (const [route, heading] of [["insights", "Insights"], ["templates", "Vorlagen"]]) {
        await view.goto(`${base}/workflows/${route}`);
        await view.getByRole("heading", { name: heading }).waitFor();
        if (route === "insights") await view.locator(".wf-insight-tile").first().waitFor();
        else await view.locator(".wf-template-card").first().waitFor();
        const sideways = await view.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(sideways <= 0, `${label} ${theme} ${route}: horizontal scroll ${sideways}px`);
        if (theme === "light" || theme === "dark") await view.screenshot({ path: `${artifacts}/a6-${label}-${theme}-${route}.png` });
      }
      await themed.close();
    }
  }
  assert.deepEqual(errors, []);
  console.log(`workflows extras e2e: ok (${themes.length} themes × desktop and phone, screenshots in test-results/workflows)`);
} finally {
  await browser.close();
}
