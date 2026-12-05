// P7 in the UI (new in Pi2Web; Pi Web tested its bundled connectors on the engine only, as
// modules/workflows/src/services/bundled-plugins.test.ts does): Workflows › Settings lists the four bundled
// plugins with their node types, Reload finds them again, and the Node Creator offers their nodes;
// a Telegram node added from it is saved with the plugin's type. Then an OAuth2 credential (as
// the GitHub plugin's) signs in through the popup against a fake provider on another origin: the
// dialog learns the outcome although the popup lost its opener there (T9.5/8).
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { api, artifacts, base, closeNdv, errorWatch, launch, suffix, until } from "./support.mjs";

/** An OAuth2 provider on its own origin: /authorize sends the browser straight back, /token issues a token. */
async function fakeProvider() {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/authorize") {
      const back = new URL(url.searchParams.get("redirect_uri") ?? "");
      back.searchParams.set("code", "e2e-code");
      back.searchParams.set("state", url.searchParams.get("state") ?? "");
      response.writeHead(302, { location: back.href });
      response.end();
      return;
    }
    request.resume();
    request.on("end", () => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ access_token: "e2e-token", token_type: "bearer", expires_in: 3600 }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}
const provider = await fakeProvider();

const browser = await launch();
const { errors, watch } = errorWatch();

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US", reducedMotion: "reduce" });
  const page = await context.newPage();
  watch(page);

  // ---- Workflows › Settings › Workflow plugins ----------------------------------------------
  await page.goto(`${base}/workflows/settings`);
  const section = page.locator("section", { has: page.getByRole("heading", { name: "Workflow plugins" }) });
  await section.waitFor();
  const rows = section.locator(".wf-plugin-row");
  await rows.first().waitFor();
  for (const [name, node] of [["pi-workflow-email", "Send Email"], ["pi-workflow-github", "GitHub Trigger"], ["pi-workflow-http", "HTTP Request"], ["pi-workflow-telegram", "Telegram"]]) {
    const row = rows.filter({ has: page.locator("strong", { hasText: name }) });
    await row.getByText("Built in").waitFor();
    await row.locator(".wf-chip", { hasText: node }).first().waitFor();
    assert.equal(await row.getByText("Not loaded").count(), 0, `${name} loaded`);
  }
  await page.screenshot({ path: `${artifacts}/a7-plugins.png` });
  await section.getByRole("button", { name: "Reload" }).click();
  await until(() => section.getByRole("button", { name: "Reload" }).isEnabled(), "the reload");
  assert.equal(await rows.count(), 4);

  // ---- the Node Creator offers the plugins' nodes ------------------------------------------
  await page.goto(`${base}/workflows`);
  await page.getByRole("button", { name: "Create workflow" }).first().click();
  await page.waitForURL(/\/workflows\/[A-Za-z0-9_-]{8,}$/);
  const id = page.url().split("/").pop();
  await page.getByRole("button", { name: "Add first step…" }).click();
  await page.locator(".wf-creator input").fill("telegram");
  await page.getByRole("option", { name: /^Telegram Trigger/ }).waitFor();
  await page.getByRole("option", { name: /^Telegram Trigger/ }).click();
  await page.getByRole("dialog", { name: /Telegram Trigger/ }).waitFor();
  await closeNdv(page);
  await page.locator(".wf-port-add").first().click();
  await page.locator(".wf-creator input").fill("http request");
  await page.getByRole("option", { name: /^HTTP Request/ }).click();
  await page.getByRole("dialog", { name: /HTTP Request/ }).waitFor();
  await closeNdv(page);
  await page.keyboard.press("Control+s");
  await page.getByRole("button", { name: "Saved" }).waitFor();
  const saved = (await api(`/api/workflows/${id}`)).workflow;
  assert.deepEqual(saved.nodes.map((node) => node.type), ["telegram.trigger", "http.request"]);
  await page.screenshot({ path: `${artifacts}/a7-creator.png` });

  // ---- OAuth2 sign-in through the popup ------------------------------------------------------
  const credentialName = `OAuth ${suffix}`;
  await page.goto(`${base}/workflows/credentials`);
  await page.getByRole("button", { name: "Create credential" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Create credential" });
  await dialog.getByLabel("Name", { exact: true }).first().fill(credentialName);
  await dialog.getByLabel("Type").selectOption("oAuth2Api");
  await dialog.locator("[data-param=grantType] select").selectOption("pkce");
  await dialog.locator("[data-param=authUrl] input").fill(`${provider.origin}/authorize`);
  await dialog.locator("[data-param=accessTokenUrl] input").fill(`${provider.origin}/token`);
  await dialog.locator("[data-param=clientId] input").fill("e2e-client");
  const popup = page.waitForEvent("popup");
  await dialog.getByRole("button", { name: "Connect" }).click();
  await (await popup).waitForEvent("close", { timeout: 15_000 });
  await dialog.getByText("Connected", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Connect again" }).waitFor();
  await page.screenshot({ path: `${artifacts}/a7-oauth2.png` });
  const credential = (await api("/api/workflows/credentials")).items.find((item) => item.name === credentialName);
  assert.equal((await api(`/api/workflows/credentials/${credential.id}`)).data.oauthTokenData, "__secret__");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await provider.close();
}
