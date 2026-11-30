// End to end: the real server, the real system pi with a mock model, and a
// browser on the dev chat page. Skipped without pi or Playwright.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";

// Playwright is not a dependency: CI machines without it skip this test.
interface Page {
  on(event: "console", listener: (m: { type(): string; text(): string }) => void): void;
  once(event: "dialog", listener: (d: { accept(text?: string): Promise<void> }) => void): void;
  goto(url: string): Promise<unknown>;
  click(selector: string): Promise<void>;
  fill(selector: string, value: string): Promise<void>;
  textContent(selector: string): Promise<string | null>;
}
interface Playwright {
  chromium: { launch(): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }> };
}
const require = createRequire(import.meta.url);
let playwright: Playwright | undefined;
try {
  playwright = require("playwright") as Playwright;
} catch {
  playwright = undefined;
}
const hasPi = spawnSync(process.env.P2W_PI_BIN ?? "pi", ["--version"]).status === 0;
const skip = !hasPi ? "pi not installed" : !playwright ? "playwright not installed" : false;

const MAIN = new URL("../../../src/main.ts", import.meta.url).pathname;
const ASK_EXTENSION = require.resolve("@pi2web/pi-rpc/testing").replace(/index\.ts$/, "ask-extension.ts");

let llm: MockLlm;
let home: string;
let server: ChildProcess;
let url: string;

before(async () => {
  if (skip) return;
  llm = await startMockLlm();
  home = mkdtempSync(join(tmpdir(), "p2w-e2e-"));
  const agentDir = join(home, ".pi", "agent");
  writeMockAgentDir(agentDir, llm.baseUrl);
  mkdirSync(join(agentDir, "extensions"));
  copyFileSync(ASK_EXTENSION, join(agentDir, "extensions", "ask.ts"));
  server = spawn(process.execPath, [MAIN], {
    env: { PATH: process.env.PATH, HOME: home, PI_OFFLINE: "1", P2W_DEV: "1", P2W_PORT: "0" },
  });
  url = await new Promise<string>((resolve, reject) => {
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
  });
});

after(async () => {
  if (skip) return;
  server.kill("SIGTERM");
  await new Promise((resolve) => server.once("exit", resolve));
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

test("dev chat: stream a reply, /compact, and answer an extension dialog", { skip }, async () => {
  const browser = await playwright!.chromium.launch();
  try {
    const page = await browser.newPage();
    const consoleErrors: string[] = [];
    page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
    await page.goto(url);
    await page.goto(new URL(`/dev/chat?cwd=${encodeURIComponent(home)}`, url).href);
    await page.click("#new");
    // Polled from Node: the page's CSP forbids the eval behind waitForFunction.
    const waitFor = async (selector: string, ok: (text: string) => boolean) => {
      for (let i = 0; i < 300; i++) {
        if (ok((await page.textContent(selector)) ?? "")) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.fail(`${selector}: ${await page.textContent(selector)}`);
    };
    const logHas = (text: string) => waitFor("#log", (t) => t.includes(text));
    await waitFor("#session", (t) => t.includes("mock/mock-1"));

    for (const [i, message] of ["hello", "again"].entries()) {
      await page.fill("#msg", message);
      await page.click("#send");
      await waitFor("#log", (t) => (t.match(/agent_settled/g) ?? []).length === i + 1);
    }
    assert.match((await page.textContent("#out")) ?? "", /Hello world[\s\S]*Hello world/);

    await page.click("#compact");
    await logHas("compact: ");

    page.once("dialog", (dialog) => void dialog.accept("Beta"));
    await page.fill("#msg", "/p2w-ask");
    await page.click("#send");
    await logHas("notify: picked Beta");
    assert.deepEqual(consoleErrors, []);
  } finally {
    await browser.close();
  }
});
