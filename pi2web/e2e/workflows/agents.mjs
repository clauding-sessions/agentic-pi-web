// Pi Web's e2e/workflows/agents.mjs, run by e2e/workflows.test.ts against Pi2Web. P3a acceptance in the UI (docs/specs/workflows/13-testing.md A3.1, A3.3),
// with the mock model as "e2e-faux/steady" and "quick" and two profiles (set up by that file):
// A profile from the Node Creator's Agents, a subagent profile on the Subagents port, the agent
// card with profile and model, a run with the live transcript (the chat panel) and the cost line,
// "Save as agent profile"; the agent editor in all 13 themes and on a phone.
import assert from "node:assert/strict";
import { api, artifacts, base, closeNdv, errorWatch, horizontalOverflow, launch, project, suffix, themes } from "./support.mjs";

const browser = await launch();
const { errors, watch } = errorWatch();


// Choosing the folder in Pi Web is what allows it, as for a chat.
await api("/api/cwd/validate", { method: "POST", body: JSON.stringify({ cwd: project }) });
const profiles = (await api("/api/workflows/agents")).profiles.map((profile) => profile.name);
assert.ok(profiles.includes("researcher") && profiles.includes("reviewer"), "start the dev server on the agent dir of agents-setup.mjs");

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US", reducedMotion: "reduce" });
  const page = await context.newPage();
  watch(page);
  await page.goto(`${base}/workflows`);
  await page.getByRole("button", { name: "Create workflow" }).first().click();
  await page.waitForURL(/\/workflows\/[A-Za-z0-9_-]{8,}$/);
  const id = page.url().split("/").pop();
  await page.getByRole("button", { name: "Add first step…" }).click();
  await page.getByRole("option", { name: /Manual Trigger/ }).waitFor();
  await page.keyboard.press("Enter");
  await closeNdv(page);

  // The Agents category lists the profiles; picking one makes a Pi Agent with it.
  await page.locator(".wf-port-add").first().click();
  await page.getByRole("option", { name: /^Agents/ }).click();
  await page.getByRole("option", { name: /^researcher/i }).waitFor();
  await page.getByRole("option", { name: /Pi Agent/ }).waitFor();
  await page.getByRole("option", { name: /^researcher/i }).click();
  const ndv = page.getByRole("dialog", { name: /researcher/i });
  await ndv.waitFor();
  await ndv.locator("[data-param=cwd] input").fill(project);
  await ndv.locator("[data-param=prompt] textarea").fill("Summarise the plan");
  await closeNdv(page);
  const card = page.locator(".wf-node.is-agent");
  await card.getByText("researcher · e2e-faux/steady").waitFor();

  // "+" on the Subagents port: the profiles as subagents.
  await page.getByRole("button", { name: "Add Subagents" }).click();
  await page.getByRole("heading", { name: "Connect to the agent" }).waitFor();
  await page.getByRole("option", { name: /^reviewer/i }).click();
  await page.locator(".wf-node.is-sub").first().waitFor();
  await page.keyboard.press("Control+s");
  await page.getByRole("button", { name: "Saved" }).waitFor();
  const saved = (await api(`/api/workflows/${id}`)).workflow;
  const agent = saved.nodes.find((node) => node.type === "pi.agent");
  const subagent = saved.nodes.find((node) => node.type === "pi.subagent");
  assert.equal(agent.parameters.agentProfile, "researcher");
  assert.equal(subagent.parameters.profile, "reviewer");
  assert.equal(saved.connections[subagent.name].ai_subagent[0][0].node, agent.name);
  await page.screenshot({ path: `${artifacts}/a3-canvas.png` });

  // A run: the transcript tab shows the session live; then the output and its cost line.
  await page.keyboard.press("Control+Enter");
  await card.dblclick();
  const agentNdv = page.getByRole("dialog", { name: new RegExp(agent.name) });
  await agentNdv.getByRole("tab", { name: "Transcript" }).click();
  await agentNdv.locator(".wf-transcript").getByText("Summarise the plan").first().waitFor({ timeout: 30_000 });
  await agentNdv.locator(".wf-transcript").getByText(/FAUX ANSWER/).first().waitFor({ timeout: 30_000 });
  await page.screenshot({ path: `${artifacts}/a3-transcript.png` });
  await page.getByRole("button", { name: "Succeeded" }).waitFor({ timeout: 30_000 });
  await agentNdv.getByRole("tab", { name: "Output" }).click();
  await agentNdv.locator(".wf-ndv-output .wf-data-meta").getByText(/turns ·/).waitFor();

  // Save as agent profile: the node then uses the new profile, which the catalog lists.
  await agentNdv.getByRole("button", { name: "Save as agent profile" }).click();
  const dialog = page.getByRole("dialog", { name: "Save as agent profile" });
  await dialog.locator("input").fill(`e2e-saved-${suffix}`);
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.waitFor({ state: "detached" });
  await closeNdv(page);
  await page.keyboard.press("Control+s");
  await page.getByRole("button", { name: "Saved" }).waitFor();
  assert.equal((await api(`/api/workflows/${id}`)).workflow.nodes.find((node) => node.type === "pi.agent").parameters.agentProfile, `e2e-saved-${suffix}`);
  assert.ok((await api(`/api/workflows/agents?cwd=${encodeURIComponent(project)}`)).profiles.some((profile) => profile.name === `e2e-saved-${suffix}`));

  // ---- themes and phone ----------------------------------------------------------------
  for (const [width, height, label] of [[1440, 900, "desktop"], [390, 844, "phone"]]) {
    for (const theme of themes) {
      const themed = await browser.newContext({ viewport: { width, height }, locale: "en-US", reducedMotion: "reduce", ...(label === "phone" ? { isMobile: true, hasTouch: true } : {}) });
      await themed.addInitScript((value) => localStorage.setItem("pi-theme", value), theme);
      const view = await themed.newPage();
      watch(view);
      await view.goto(`${base}/workflows/${id}`);
      await view.locator(".wf-node.is-agent").waitFor();
      const overflow = await horizontalOverflow(view);
      assert.ok(overflow <= 0, `${label} ${theme}: horizontal scroll ${overflow}px`);
      await view.screenshot({ path: `${artifacts}/a3-${label}-${theme}-agent.png` });
      await themed.close();
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
