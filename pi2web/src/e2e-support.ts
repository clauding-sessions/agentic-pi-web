// For the browser tests: the real server and the system pi with a mock model,
// and Chromium through Playwright. Routes of later tasks that a page needs to
// get there are answered in the browser (`openComposer`); every /api/agent
// route is the real one. Tests skip without pi, Playwright or a build.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UI_EXTENSION, startMockLlm, writeMockAgentDir, type MockLlm, type MockLlmOptions } from "@pi2web/pi-rpc/testing";

export interface Locator {
  fill(value: string): Promise<void>;
  press(key: string): Promise<void>;
  click(): Promise<void>;
  count(): Promise<number>;
  first(): Locator;
  inputValue(): Promise<string>;
  locator(selector: string): Locator;
  setInputFiles(files: { name: string; mimeType: string; buffer: Buffer }[]): Promise<void>;
}
export interface Route {
  fulfill(response: { json: unknown }): Promise<void>;
}
export interface Page {
  on(event: "pageerror", listener: (e: Error) => void): void;
  route(url: string | RegExp, handler: (route: Route) => Promise<void> | void): Promise<void>;
  goto(url: string): Promise<unknown>;
  locator(selector: string): Locator;
  textContent(selector: string): Promise<string | null>;
  reload(): Promise<unknown>;
  url(): string;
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
export const skipE2e = !hasPi ? "pi not installed" : !playwright ? "playwright not installed" : !built ? "web app not built (npm run build)" : false;

const MAIN = new URL("./main.ts", import.meta.url).pathname;

export interface Ui {
  llm: MockLlm;
  home: string;
  project: string;
  origin: string;
  /** A page on the project's new-session composer; `routes` answers more of later tasks' routes. */
  openComposer(routes?: (page: Page) => Promise<void>): Promise<{ page: Page; errors: string[] }>;
  /** An authenticated request to the server, as the page makes it. */
  api(path: string, init?: { method?: string; body?: unknown }): Promise<Response>;
  stop(): Promise<void>;
}

/** Starts the mock model, the server (with the test extension) and Chromium. */
export async function startUi(llmOptions: MockLlmOptions): Promise<Ui> {
  const llm = await startMockLlm(llmOptions);
  const home = mkdtempSync(join(tmpdir(), "p2w-ui-"));
  writeMockAgentDir(join(home, ".pi", "agent"), llm.baseUrl);
  mkdirSync(join(home, ".pi", "agent", "extensions"));
  copyFileSync(UI_EXTENSION, join(home, ".pi", "agent", "extensions", "p2w-ui.ts"));
  const project = join(home, "project");
  mkdirSync(project);
  const server: ChildProcess = spawn(process.execPath, [MAIN], { env: { PATH: process.env.PATH, HOME: home, PI_OFFLINE: "1", P2W_PORT: "0" } });
  const startUrl = new URL(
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
  const browser = await (playwright as NonNullable<typeof playwright>).chromium.launch();
  const auth = `Basic ${Buffer.from(`pi:${startUrl.searchParams.get("token") ?? ""}`).toString("base64")}`;

  return {
    llm,
    home,
    project,
    origin: startUrl.origin,
    async openComposer(routes) {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/api/cwd/validate", (route) =>
        route.fulfill({ json: { success: true, cwd: project, projectRoot: project, projectKey: project } }),
      );
      await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { sessions: [], sessionListVersion: 0 } }));
      await routes?.(page);
      await page.goto(startUrl.href);
      await page.goto(new URL(`/?cwd=${encodeURIComponent(project)}`, startUrl.origin).href);
      return { page, errors };
    },
    api(path, init = {}) {
      return fetch(new URL(path, startUrl.origin), {
        method: init.method ?? (init.body === undefined ? "GET" : "POST"),
        headers: { authorization: auth, origin: startUrl.origin, ...(init.body === undefined ? {} : { "content-type": "application/json" }) },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
    },
    async stop() {
      await browser.close();
      server.kill("SIGTERM");
      await new Promise((resolve) => server.once("exit", resolve));
      await llm.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits until the page's text passes `ok`. Polled from Node: the page's CSP forbids waitForFunction's eval. */
export async function waitFor(page: Page, ok: (text: string) => boolean, what: string): Promise<string> {
  let text = "";
  for (let i = 0; i < 300; i++) {
    text = (await page.textContent("body").catch(() => null)) ?? "";
    if (ok(text)) return text;
    await sleep(50);
  }
  return assert.fail(`${what}: ${text.slice(-300)}`);
}

/** How many elements match once `ok` holds, or after five seconds. */
export async function countUntil(page: Page, selector: string, ok: (n: number) => boolean): Promise<number> {
  let n = 0;
  for (let i = 0; i < 100; i++) {
    n = await page.locator(selector).count();
    if (ok(n)) return n;
    await sleep(50);
  }
  return n;
}

/** Waits until the run is over: the composer offers to send again, not to stop. */
export async function runEnded(page: Page): Promise<void> {
  for (let i = 0; i < 200 && (await page.locator("button:has-text('Stop')").count()) > 0; i++) await sleep(50);
  assert.equal(await page.locator("button:has-text('Stop')").count(), 0, "the run ended");
}
