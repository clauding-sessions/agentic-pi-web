// Acceptance of T3.1–T3.3: chat in the real UI, the real server and the system pi
// with a mock model, streaming and Stop included. Routes of later tasks the
// page needs to get there (the project check of T5.4, the session list of
// T4.1) are answered in the browser; every /api/agent route is the real one.
// Skipped without pi, Playwright or a build (`npm run build`).
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { UI_EXTENSION, startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";

interface Locator {
  fill(value: string): Promise<void>;
  press(key: string): Promise<void>;
  click(): Promise<void>;
  count(): Promise<number>;
  first(): Locator;
  inputValue(): Promise<string>;
  locator(selector: string): Locator;
}
interface Route {
  fulfill(response: { json: unknown }): Promise<void>;
}
interface Page {
  on(event: "pageerror", listener: (e: Error) => void): void;
  route(url: string | RegExp, handler: (route: Route) => Promise<void> | void): Promise<void>;
  goto(url: string): Promise<unknown>;
  locator(selector: string): Locator;
  textContent(selector: string): Promise<string | null>;
  reload(): Promise<unknown>;
}
interface Browser {
  newPage(): Promise<Page>;
  close(): Promise<void>;
}
const require = createRequire(import.meta.url);
let playwright: { chromium: { launch(): Promise<Browser> } } | undefined;
try {
  playwright = require("playwright") as typeof playwright;
} catch {
  playwright = undefined;
}
const hasPi = spawnSync(process.env.P2W_PI_BIN ?? "pi", ["--version"]).status === 0;
const built = existsSync(new URL("../packages/web/dist/index.html", import.meta.url));
const skip = !hasPi ? "pi not installed" : !playwright ? "playwright not installed" : !built ? "web app not built (npm run build)" : false;

const MAIN = new URL("./main.ts", import.meta.url).pathname;
/** A reply long enough to stop while it streams. */
const SLOW_PIECES = Array.from({ length: 60 }, (_, i) => `word${i} `);

let llm: MockLlm;
let home: string;
let project: string;
let server: ChildProcess;
let startUrl: URL;
let browser: Browser;

before(async () => {
  if (skip) return;
  llm = await startMockLlm({
    reply: (request) => (JSON.stringify(request).includes("take your time") ? SLOW_PIECES : ["Hello", " from", " pi"]),
    delayMs: 100,
  });
  home = mkdtempSync(join(tmpdir(), "p2w-chat-ui-"));
  writeMockAgentDir(join(home, ".pi", "agent"), llm.baseUrl);
  mkdirSync(join(home, ".pi", "agent", "extensions"));
  copyFileSync(UI_EXTENSION, join(home, ".pi", "agent", "extensions", "p2w-ui.ts"));
  project = join(home, "project");
  mkdirSync(project);
  server = spawn(process.execPath, [MAIN], { env: { PATH: process.env.PATH, HOME: home, PI_OFFLINE: "1", P2W_PORT: "0" } });
  startUrl = new URL(
    await new Promise<string>((resolve, reject) => {
      let out = "";
      const timer = setTimeout(() => reject(new Error("server did not start")), 15_000);
      server.stdout?.on("data", (d) => {
        out += d;
        const match = /Open: (\S+)/.exec(out);
        if (match?.[1]) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
    }),
  );
  browser = await playwright!.chromium.launch();
});

after(async () => {
  if (skip) return;
  await browser.close();
  server.kill("SIGTERM");
  await new Promise((resolve) => server.once("exit", resolve));
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

async function openComposer(): Promise<{ page: Page; errors: string[] }> {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/cwd/validate", (route) =>
    route.fulfill({ json: { success: true, cwd: project, projectRoot: project, projectKey: project } }),
  );
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { sessions: [], sessionListVersion: 0 } }));
  await page.goto(startUrl.href);
  await page.goto(new URL(`/?cwd=${encodeURIComponent(project)}`, startUrl.origin).href);
  return { page, errors };
}

async function waitFor(page: Page, ok: (text: string) => boolean, what: string): Promise<string> {
  // Polled from Node: the page's CSP forbids the eval behind waitForFunction.
  let text = "";
  for (let i = 0; i < 300; i++) {
    text = (await page.textContent("body").catch(() => null)) ?? "";
    if (ok(text)) return text;
    await new Promise((r) => setTimeout(r, 50));
  }
  return assert.fail(`${what}: ${text.slice(-300)}`);
}

async function running(): Promise<string[]> {
  const token = startUrl.searchParams.get("token") ?? "";
  const res = await fetch(new URL("/api/agent/running", startUrl.origin), {
    headers: { authorization: `Basic ${Buffer.from(`pi:${token}`).toString("base64")}` },
  });
  assert.equal(res.status, 200);
  return ((await res.json()) as { runningSessionIds: string[] }).runningSessionIds;
}

test("chat in the real UI: the reply streams in and stays", { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await openComposer();
  const input = page.locator("textarea").first();
  await input.fill("hello there");
  await input.press("Enter");
  await waitFor(page, (t) => t.includes("hello there"), "the prompt's bubble");
  await waitFor(page, (t) => t.includes("Hello from pi"), "the streamed reply");
  // The run is over: the composer offers to send again, not to stop.
  for (let i = 0; i < 100 && (await page.locator("button:has-text('Stop')").count()) > 0; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await page.locator("button:has-text('Stop')").count(), 0);
  assert.deepEqual(errors, []);
});

test("Stop ends a reply while it streams", { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await openComposer();
  const input = page.locator("textarea").first();
  await input.fill("take your time");
  await input.press("Enter");
  await waitFor(page, (t) => t.includes("word2"), "the reply streaming");
  await page.locator("button:has-text('Stop')").first().click();
  for (let i = 0; i < 100 && (await page.locator("button:has-text('Stop')").count()) > 0; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await page.locator("button:has-text('Stop')").count(), 0, "the run ended");
  const text = await waitFor(page, (t) => t.includes("word"), "the reply so far");
  assert.ok(!text.includes(SLOW_PIECES.at(-1)!.trim()), "the reply was cut short");
  assert.deepEqual(await running(), []);
  assert.deepEqual(errors, []);
});

async function countUntil(page: Page, selector: string, ok: (n: number) => boolean): Promise<number> {
  let n = 0;
  for (let i = 0; i < 100; i++) {
    n = await page.locator(selector).count();
    if (ok(n)) return n;
    await new Promise((r) => setTimeout(r, 50));
  }
  return n;
}

test("/ offers compact when idle and while a reply streams (B9), and a run is not stopped by it", { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await openComposer();
  const input = page.locator("textarea").first();
  await input.fill("/");
  assert.ok((await countUntil(page, "button:has-text('/compact')", (n) => n > 0)) > 0, "idle: /compact listed");
  await input.fill("");

  await input.fill("take your time");
  await input.press("Enter");
  await waitFor(page, (t) => t.includes("word2"), "the reply streaming");
  await input.fill("/");
  assert.ok((await countUntil(page, "button:has-text('/compact')", (n) => n > 0)) > 0, "running: /compact listed");
  assert.equal(await page.locator("button:has-text('/reload')").count(), 0, "running: /reload is not");
  await input.fill("/compact");
  await input.press("Enter");
  // The compaction waits for the run's end: the reply is written to its last word.
  await waitFor(page, (t) => t.includes(SLOW_PIECES.at(-1)!.trim()), "the whole reply");
  assert.deepEqual(errors, []);
});

test("an extension's dialogs, notices, status, widget and editor text in the real UI", { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await openComposer();
  const input = page.locator("textarea").first();
  // The palette's command list starts the session.
  await input.fill("/p2w-ui");
  await countUntil(page, "button:has-text('/p2w-ui')", (n) => n > 0);
  await input.press("Enter"); // completes the command
  await input.press("Enter"); // sends it

  const dialog = page.locator("[role=dialog]").first();
  await countUntil(page, "[role=dialog] [role=button][aria-label='Green']", (n) => n > 0);
  await dialog.locator("[role=button][aria-label='Green']").click();
  await waitFor(page, (t) => t.includes("Go on with the test"), "the confirm dialog");
  await dialog.locator("button:has-text('Confirm')").click();
  await waitFor(page, (t) => t.includes("Your name"), "the input dialog");
  await dialog.locator("input").fill("Ada");
  await dialog.locator("input").press("Enter");
  await waitFor(page, (t) => t.includes("A note"), "the editor dialog");
  assert.equal(await dialog.locator("textarea").inputValue(), "draft note");
  await dialog.locator("textarea").fill("my note");
  await dialog.locator("button:has-text('Submit')").click();

  await waitFor(page, (t) => t.includes("answers: Green true Ada my note"), "the notification");
  await waitFor(page, (t) => t.includes("status Green"), "the status");
  // A widget is a tab named by its key; it opens on click.
  await page.locator("button.extension-widget-trigger[aria-label*=': p2w,']").first().click();
  await waitFor(page, (t) => t.includes("widget Ada"), "the widget");
  // setTitle reaches the page, but the app keeps its own window title, as Pi Web did.
  for (let i = 0; i < 100 && (await input.inputValue()) !== "text from the extension"; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await input.inputValue(), "text from the extension");
  assert.equal(await page.locator("[role=dialog]").count(), 0, "every dialog closed");

  // After a reload the page opens the session through /api/sessions/:id (T4.1);
  // that statuses and widgets come back is tested on the server until then.
  assert.deepEqual(errors, []);
});
