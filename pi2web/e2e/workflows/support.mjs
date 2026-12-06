// What the workflow E2E scripts share (T9.6): the server e2e/workflows.test.ts
// started, reached the way a person does. Pages log in once through the
// startup URL (the cookie); `api` is an authenticated request as the page makes
// it; `publicBase` is the public listener (webhooks, forms, chats; W1).
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { THEME_OPTIONS } from "../../packages/web/lib/appearance/theme.ts";

// Playwright as src/e2e-support.ts finds it (installed globally, not a dependency).
const { chromium } = createRequire(import.meta.url)("playwright");

const env = (name) => {
  const value = process.env[name];
  assert.ok(value, `${name} is set by e2e/workflows.test.ts`);
  return value;
};

export const startUrl = new URL(env("E2E_START_URL"));
export const base = startUrl.origin;
export const publicBase = env("E2E_PUBLIC_URL").replace(/\/$/, "");
export const project = env("E2E_PROJECT");
export const artifacts = env("E2E_ARTIFACTS");
mkdirSync(artifacts, { recursive: true });
export const themes = THEME_OPTIONS.map(({ id }) => id).filter((id) => id !== "auto");
assert.equal(themes.length, 13);
export const suffix = Date.now().toString(36);

const authorization = `Basic ${Buffer.from(`pi:${startUrl.searchParams.get("token") ?? ""}`).toString("base64")}`;

/** An authenticated request to the server, as the page makes it. */
export function request(path, init = {}) {
  return fetch(`${base}${path}`, { ...init, headers: { authorization, origin: base, ...(init.headers ?? {}) } });
}

/** A JSON request to the server's API; fails the script on an error status. */
export async function api(path, init = {}) {
  const response = await request(path, { ...init, headers: { "content-type": "application/json", ...(init.headers ?? {}) } });
  const body = response.status === 204 ? null : await response.json();
  assert.ok(response.ok, `${init.method ?? "GET"} ${path}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

/** Chromium whose contexts are logged in: each visits the startup URL first, as the person does. */
export async function launch() {
  const browser = await chromium.launch();
  return {
    /** `login: false`: a visitor of the public pages, without the cookie. */
    async newContext(options = {}, { login = true } = {}) {
      const context = await browser.newContext(options);
      if (!login) return context;
      const page = await context.newPage();
      await page.goto(startUrl.href);
      await page.close();
      return context;
    },
    close: () => browser.close(),
  };
}

/** Page errors and console errors, collected for the script's last assertion. */
export function errorWatch() {
  const errors = [];
  const watch = (page) => {
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && !/Failed to load resource/.test(message.text())) errors.push(message.text());
    });
  };
  return { errors, watch };
}

/** No horizontal scrolling on the page. */
export async function horizontalOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

export const node = (name, type, parameters, position) => ({ id: name.replace(/\W/g, "_"), name, type, typeVersion: 1, position, parameters });
export const link = (...names) => Object.fromEntries(names.slice(0, -1).map((name, index) => [name, { main: [[{ node: names[index + 1], type: "main", index: 0 }]] }]));
export const closeNdv = (page) => page.locator(".wf-ndv-head").getByRole("button", { name: "Close" }).click();

/** Waits until `read()` is truthy, polled from Node (the page's CSP forbids waitForFunction's eval). */
export async function until(read, what, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    const value = await read();
    if (value) return value;
  }
  return assert.fail(`timed out waiting for ${what}`);
}
