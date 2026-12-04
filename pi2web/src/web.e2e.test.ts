// End to end: the built web app served by `pi2web`, in a browser. Token login
// from the start URL and from the login page, the pages under the page CSP.
// Skipped without Playwright or without a build (`npm run build`).
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

// Playwright is not a dependency: machines without it skip this test.
interface Page {
  on(event: "console", listener: (m: { type(): string; text(): string }) => void): void;
  on(event: "pageerror", listener: (e: Error) => void): void;
  goto(url: string): Promise<unknown>;
  url(): string;
  fill(selector: string, value: string): Promise<void>;
  click(selector: string): Promise<void>;
  textContent(selector: string): Promise<string | null>;
  title(): Promise<string>;
}
interface Browser {
  newPage(): Promise<Page>;
  close(): Promise<void>;
}
interface Playwright {
  chromium: { launch(): Promise<Browser> };
}
const require = createRequire(import.meta.url);
let playwright: Playwright | undefined;
try {
  playwright = require("playwright") as Playwright;
} catch {
  playwright = undefined;
}
const built = existsSync(new URL("../packages/web/dist/index.html", import.meta.url));
const skip = !playwright ? "playwright not installed" : !built ? "web app not built (npm run build)" : false;

const MAIN = new URL("./main.ts", import.meta.url).pathname;

let home: string;
let server: ChildProcess;
let startUrl: URL;
let browser: Browser;

before(async () => {
  if (skip) return;
  home = mkdtempSync(join(tmpdir(), "p2w-web-e2e-"));
  server = spawn(process.execPath, [MAIN], {
    env: { PATH: process.env.PATH, HOME: home, PI_OFFLINE: "1", P2W_PORT: "0", P2W_PUBLIC_PORT: "0" },
  });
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
  rmSync(home, { recursive: true, force: true });
});

/** Console problems, minus the 404s of API routes later tasks add. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("console", (m) => {
    if (m.type() !== "error" && m.type() !== "warning") return;
    if (/Failed to load resource: the server responded with a status of 404/.test(m.text())) return;
    problems.push(m.text());
  });
  page.on("pageerror", (e) => problems.push(e.message));
  return problems;
}

async function waitFor(page: Page, selector: string, ok: (text: string) => boolean): Promise<string> {
  // Polled from Node: the page's CSP forbids the eval behind waitForFunction.
  let text = "";
  for (let i = 0; i < 200; i++) {
    text = (await page.textContent(selector).catch(() => null)) ?? "";
    if (ok(text)) return text;
    await new Promise((r) => setTimeout(r, 50));
  }
  return assert.fail(`${selector}: ${text}`);
}

test("the start URL signs in and the app renders under the CSP", { skip }, async () => {
  const page = await browser.newPage();
  const problems = watch(page);
  await page.goto(startUrl.href);
  assert.equal(new URL(page.url()).search, "", "the token leaves the address bar");
  await waitFor(page, "body", (t) => t.includes("Pi2Web"));
  assert.equal(await page.title(), "Pi2Web");
  await page.goto(new URL("/workflows", startUrl).href);
  await waitFor(page, "body", (t) => t.includes("Workflows"));
  assert.deepEqual(problems, []);
});

test("the login page takes the access token and returns to the page asked for", { skip }, async () => {
  const page = await browser.newPage();
  const problems = watch(page);
  await page.goto(new URL("/workflows", startUrl.origin).href);
  assert.equal(new URL(page.url()).pathname, "/login");
  await waitFor(page, "label", (t) => t === "Access token");

  await page.fill("#web-login-password", "wrong");
  await page.click("button[type=submit]");
  await waitFor(page, ".web-login-error", (t) => t === "Incorrect access token");
  // A failed attempt blocks the next one for a second (the login throttle).
  await new Promise((r) => setTimeout(r, 1_100));

  await page.fill("#web-login-password", startUrl.searchParams.get("token") ?? "");
  await page.click("button[type=submit]");
  await waitFor(page, "body", (t) => t.includes("Executions"));
  assert.equal(new URL(page.url()).pathname, "/workflows");
  // The wrong token's 401 is the one expected console error.
  assert.deepEqual(problems.filter((p) => !/status of 401/.test(p)), []);
});
