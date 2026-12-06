// Acceptance of T8.1's UI in the real browser on the real server, system pi
// and bubblewrap: Settings › Sandbox makes the project start its sessions
// sandboxed; the composer shows it, a command the model runs cannot read
// ~/.ssh, and switching the sandbox off in the composer lets the same command
// read it. Skipped without pi, Playwright, a build or bubblewrap.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and model requests by path */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { findLauncher } from "@pi2web/sandbox";
import { countUntil, runEnded, skipE2e, startUi, waitFor, type Ui } from "./e2e-support.ts";

const skip = skipE2e || (findLauncher(process.platform, process.env.PATH) ? false : "no sandbox program (bwrap) installed");
let ui: Ui;
const secret = () => join(ui.home, ".ssh", "id_test");

const textOf = (message: any): string => (typeof message?.content === "string" ? message.content : (message?.content ?? []).map((p: any) => p.text ?? "").join(""));

before(async () => {
  if (skip) return;
  ui = await startUi({
    reply: (request: any) => {
      const last = request.messages?.at(-1);
      if (last?.role === "tool") return ["Done."];
      const text = textOf(last);
      if (text.startsWith("run ")) return { toolCalls: [{ name: "bash", arguments: { command: text.slice(4) } }] };
      return ["Hi"];
    },
  });
  mkdirSync(join(ui.home, ".ssh"));
  writeFileSync(secret(), "secret key\n");
  await ui.api("/api/cwd/validate", { body: { cwd: ui.project } });
});

after(async () => {
  if (!skip) await ui.stop();
});

test("Settings › Sandbox starts the project's sessions sandboxed; the composer switches it off", { skip, timeout: 180_000 }, async () => {
  const { page, errors } = await ui.openComposer();
  // Settings › Sandbox: this project, on, no network.
  await page.locator("button[aria-label='Settings']").first().click();
  await page.locator(`[role="dialog"][aria-label="Settings"] button:has-text("Sandbox")`).first().click();
  await page.locator('button:has-text("Add this project")').first().click();
  await page.locator('button:has-text("Save")').last().click();
  for (let i = 0; i < 100; i++) {
    const body = (await (await ui.api("/api/sandbox/settings")).json()) as any;
    if (body.settings.projects.length === 1) {
      assert.deepEqual(body.settings.projects, [{ path: ui.project, enabled: true, network: false }]);
      break;
    }
    assert.ok(i < 99, "the project's choice was not saved");
    await new Promise((r) => setTimeout(r, 100));
  }

  // A new composer starts from it.
  await page.reload();
  await countUntil(page, "button[aria-label='Change sandbox'][title='Sandbox: On']", (n) => n > 0);
  const send = async (text: string, count: number) => {
    const input = page.locator("textarea").first();
    await input.fill(text);
    await input.press("Enter");
    await waitFor(page, (t) => t.split("Done.").length > count, "the reply");
    await runEnded(page);
  };
  const lastResult = async (id: string) => {
    const detail = (await (await ui.api(`/api/sessions/${id}`)).json()) as any;
    return { text: textOf(detail.context.messages.findLast((m: any) => m.role === "toolResult")), sandbox: detail.sandbox };
  };

  await send(`run cat ${secret()}`, 1);
  const id = new URL(page.url()).searchParams.get("session");
  assert.ok(id);
  const inside = await lastResult(id);
  assert.match(inside.text, /No such file or directory/, inside.text);
  assert.deepEqual(inside.sandbox, { enabled: true, network: false });

  // Off, from the composer: the same command reads the file.
  const off = "[role='menuitemradio']:has-text('Off')";
  for (let i = 0; i < 10 && (await page.locator(off).count()) === 0; i++) {
    await page.locator("button[aria-label='Change sandbox']").first().click();
    await countUntil(page, off, (n) => n > 0);
  }
  await page.locator(off).first().click();
  await countUntil(page, "button[aria-label='Change sandbox'][title='Sandbox: Off']", (n) => n > 0);
  await send(`run cat ${secret()}`, 2);
  const outside = await lastResult(id);
  assert.match(outside.text, /secret key/);
  assert.equal(outside.sandbox, undefined);
  assert.deepEqual(errors, []);
});

test("Settings › Sandbox offers tool folders and frees a sensitive place in a granted home", { skip, timeout: 120_000 }, async () => {
  mkdirSync(join(ui.home, ".cargo", "bin"), { recursive: true });
  writeFileSync(join(ui.home, ".bashrc"), "# start\n");
  const { page, errors } = await ui.openComposer();
  await page.locator("button[aria-label='Settings']").first().click();
  await page.locator(`[role="dialog"][aria-label="Settings"] button:has-text("Sandbox")`).first().click();
  await page.locator('button:has-text("~/.cargo/bin")').first().click();
  await page.locator('button:has-text("Add folder")').first().click();
  await page.locator("input[aria-label='Folder']").last().fill(ui.home);
  await page.locator("select[aria-label='Access']").last().selectOption("write");
  await page.locator("button[aria-label='Free: ~/.bashrc']").first().click();
  await page.locator('button:has-text("Save")').last().click();
  for (let i = 0; i < 100; i++) {
    const { settings } = (await (await ui.api("/api/sandbox/settings")).json()) as any;
    if (settings.writableSensitive) {
      assert.deepEqual(settings.folders, [{ path: join(ui.home, ".cargo", "bin"), access: "read" }, { path: ui.home, access: "write" }]);
      assert.deepEqual(settings.writableSensitive, [join(ui.home, ".bashrc")]);
      break;
    }
    assert.ok(i < 99, "the settings were not saved");
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.deepEqual(errors, []);
});

test("the composer grants a folder to one session, typed or browsed to", { skip, timeout: 180_000 }, async () => {
  const shared = join(ui.home, "session-shared");
  mkdirSync(shared, { recursive: true });
  // Only this project on, nothing granted in Settings.
  const settings = { version: 1, folders: [], projects: [{ path: ui.project, enabled: true, network: false }] };
  assert.equal((await ui.api("/api/sandbox/settings", { method: "PUT", body: { settings } })).status, 200);
  const { page, errors } = await ui.openComposer();
  await countUntil(page, "button[aria-label='Change sandbox'][title='Sandbox: On']", (n) => n > 0);
  await page.locator("button[aria-label='Change sandbox']").first().click();
  await page.locator("[role='menuitem']:has-text('Folders for this session')").first().click();
  const dialog = page.locator("[role='dialog'][aria-label='Folders for this session']");
  await dialog.locator('button:has-text("Add folder")').click();
  // Browsed to: the picker's typed path is selected.
  await dialog.locator('button:has-text("Browse…")').click();
  await page.locator("[role='dialog'][aria-label='Select directory'] input").first().fill(shared);
  await page.locator('button:has-text("Select this folder")').click();
  const folderInput = dialog.locator("input[aria-label='Folder']");
  for (let i = 0; i < 100 && (await folderInput.inputValue()) !== shared; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(await folderInput.inputValue(), shared, "the picked folder is in the row");
  await dialog.locator("select[aria-label='Access']").selectOption("write");
  await dialog.locator('button:has-text("Save")').click();

  const input = page.locator("textarea").first();
  await input.fill(`run echo own > ${join(shared, "own.txt")}`);
  await input.press("Enter");
  await waitFor(page, (t) => t.includes("Done."), "the reply");
  await runEnded(page);
  const id = new URL(page.url()).searchParams.get("session");
  assert.ok(id);
  const detail = (await (await ui.api(`/api/sessions/${id}`)).json()) as any;
  assert.deepEqual(detail.sandbox, { enabled: true, network: false, folders: [{ path: shared, access: "write" }] });
  const result = detail.context.messages.findLast((m: any) => m.role === "toolResult");
  assert.equal(textOf(result).includes("Read-only"), false, textOf(result));
  assert.deepEqual(errors, []);
});
