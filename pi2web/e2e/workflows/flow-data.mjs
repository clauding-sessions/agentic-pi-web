// Pi Web's e2e/workflows/flow-data.mjs, run by e2e/workflows.test.ts against Pi2Web. P4 acceptance in the UI (docs/specs/workflows/13-testing.md A4.1, A4.2).
// The Code node's editor and console, a file in the NDV with its download, Retry of a failed
// execution with the current workflow, Debug in editor (pin data), a Wait resumed from the
// executions view; the Code node's NDV in all themes and on a phone.
import assert from "node:assert/strict";
import { api, artifacts, base, errorWatch, horizontalOverflow, launch, link, node, request, themes } from "./support.mjs";

const browser = await launch();
const { errors, watch } = errorWatch();

async function create(name, nodes, connections) {
  return (await api("/api/workflows", { method: "POST", body: JSON.stringify({ workflow: { name, nodes, connections } }) })).workflow;
}
async function waitFor(check, label, timeout = 30_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US", reducedMotion: "reduce", acceptDownloads: true });
  const page = await context.newPage();
  watch(page);

  // ---- Code node: highlighted editor, run, console; a CSV file with its download -------------
  const code = await create("P4 code", [
    node("Start", "pi.manualTrigger", {}, [0, 0]),
    node("Code", "core.code", { language: "javaScript", mode: "runOnceForAllItems", jsCode: "console.log('making', 3, 'rows');\nreturn [1, 2, 3].map((n) => ({ n, square: n * n }));" }, [240, 0]),
    node("Csv", "core.convertToFile", { operation: "csv", options: { fileName: "squares.csv" } }, [480, 0]),
  ], link("Start", "Code", "Csv"));
  await page.goto(`${base}/workflows/${code.id}`);
  await page.locator(".react-flow__node").nth(1).waitFor();
  await page.keyboard.press("Control+Enter");
  await page.getByRole("button", { name: "Succeeded" }).waitFor({ timeout: 30_000 });
  await page.locator(".react-flow__node").filter({ hasText: "Code" }).dblclick();
  const ndv = page.getByRole("dialog", { name: /Code/ });
  await ndv.locator(".wf-code-editor").waitFor();
  await ndv.locator(".wf-code-layer .token").first().waitFor({ timeout: 15_000 });
  await ndv.locator(".wf-console").getByText("making 3 rows").waitFor();
  await page.screenshot({ path: `${artifacts}/a4-code.png` });
  // Typing keeps the highlighting in step; Tab indents.
  const area = ndv.locator(".wf-code-input");
  await area.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.type("// done");
  assert.match(await area.inputValue(), /\n {2}\/\/ done$/);
  await page.keyboard.press("Escape");
  await page.locator(".wf-ndv-head").getByRole("button", { name: "Close" }).click().catch(() => undefined);
  await page.locator(".react-flow__node").filter({ hasText: "Csv" }).dblclick();
  const csvNdv = page.getByRole("dialog", { name: /Csv/ });
  const download = csvNdv.locator(".wf-binaries").getByRole("link", { name: "Download" });
  await download.waitFor();
  const href = await download.getAttribute("href");
  const csv = href.startsWith("data:") ? Buffer.from(href.split(",")[1], "base64").toString() : await (await request(href)).text();
  assert.equal(csv, "n,square\r\n1,1\r\n2,4\r\n3,9\r\n");
  await page.locator(".wf-ndv-head").getByRole("button", { name: "Close" }).click();

  // ---- Retry with the current workflow; Debug in editor ----------------------------------------
  const failing = await create("P4 retry", [
    node("Start", "pi.manualTrigger", {}, [0, 0]),
    node("Prepare", "core.set", { mode: "manual", assignments: { assignments: [{ id: "a", name: "value", value: 42, type: "number" }] } }, [240, 0]),
    node("Check", "core.stopAndError", { errorType: "message", errorMessage: "Check failed" }, [480, 0]),
  ], link("Start", "Prepare", "Check"));
  const { executionId: failedId } = await api(`/api/workflows/${failing.id}/run`, { method: "POST", body: "{}" });
  await waitFor(async () => (await api(`/api/workflows/executions/${failedId}`)).execution.status === "error", "the failing run");
  // Fix the workflow, then retry the failed execution with it.
  const saved = (await api(`/api/workflows/${failing.id}`)).workflow;
  await api(`/api/workflows/${failing.id}`, { method: "PUT", body: JSON.stringify({ versionId: saved.versionId, workflow: { ...saved, nodes: saved.nodes.map((entry) => (entry.name === "Check" ? node("Check", "core.noOp", {}, [480, 0]) : entry)) } }) });
  await page.goto(`${base}/workflows/${failing.id}/executions/${failedId}`);
  await page.getByRole("button", { name: "Retry" }).click();
  await page.getByRole("menuitem", { name: "With the current workflow" }).click();
  await page.waitForURL((url) => url.pathname.includes("/executions/") && !url.pathname.endsWith(failedId));
  const retryId = page.url().split("/").pop();
  await waitFor(async () => (await api(`/api/workflows/executions/${retryId}`)).execution.status === "success", "the retry");
  const retried = await api(`/api/workflows/executions/${retryId}?includeData=1`);
  assert.equal(retried.execution.mode, "retry");
  assert.equal(retried.runData.Check[0].data.main[0][0].json.value, 42);
  // Debug in editor: the failed run's outputs are pinned in the editor.
  await page.goto(`${base}/workflows/${failing.id}/executions/${failedId}`);
  await page.getByRole("button", { name: "Debug in editor" }).click();
  await page.getByText("Pinned the data of 2 nodes from the execution").waitFor();
  await page.keyboard.press("Control+s");
  await page.getByRole("button", { name: "Saved" }).waitFor();
  const pinned = (await api(`/api/workflows/${failing.id}`)).workflow.pinData;
  assert.deepEqual(Object.keys(pinned).sort(), ["Prepare", "Start"]);
  assert.equal(pinned.Prepare[0].json.value, 42);

  // ---- A Wait on its resume URL, resumed from the executions view -----------------------------
  const waiting = await create("P4 wait", [
    node("Start", "pi.manualTrigger", {}, [0, 0]),
    node("Wait", "core.wait", { resume: "webhook", httpMethod: "POST" }, [240, 0]),
    node("After", "core.noOp", {}, [480, 0]),
  ], link("Start", "Wait", "After"));
  const { executionId: waitId } = await api(`/api/workflows/${waiting.id}/run`, { method: "POST", body: "{}" });
  await waitFor(async () => (await api(`/api/workflows/executions/${waitId}`)).execution.status === "waiting", "the wait");
  await page.goto(`${base}/workflows/${waiting.id}/executions/${waitId}`);
  await page.getByText("for its resume URL").waitFor();
  await page.screenshot({ path: `${artifacts}/a4-waiting.png` });
  await page.getByRole("button", { name: "Resume now" }).click();
  await waitFor(async () => (await api(`/api/workflows/executions/${waitId}`)).execution.status === "success", "the resumed run");

  // ---- themes and phone: the Code node's NDV ---------------------------------------------------
  for (const [width, height, label] of [[1440, 900, "desktop"], [390, 844, "phone"]]) {
    for (const theme of themes) {
      const themed = await browser.newContext({ viewport: { width, height }, locale: "en-US", reducedMotion: "reduce", ...(label === "phone" ? { isMobile: true, hasTouch: true } : {}) });
      await themed.addInitScript((value) => localStorage.setItem("pi-theme", value), theme);
      const view = await themed.newPage();
      watch(view);
      await view.goto(`${base}/workflows/${code.id}`);
      await view.locator(".react-flow__node").filter({ hasText: "Code" }).first().waitFor();
      if (label === "desktop") await view.locator(".react-flow__node").filter({ hasText: "Code" }).dblclick();
      else await view.locator(".react-flow__node").filter({ hasText: "Code" }).tap();
      await view.locator(".wf-code-editor").waitFor();
      const overflow = await horizontalOverflow(view);
      assert.ok(overflow <= 0, `${label} ${theme}: horizontal scroll ${overflow}px`);
      await view.screenshot({ path: `${artifacts}/a4-${label}-${theme}-code.png` });
      await themed.close();
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
