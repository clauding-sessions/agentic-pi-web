// Acceptance of T12.4 in the real UI: a PC paired through Settings › Remote's
// routes runs a session that the browser leads like a local one. The runner
// (real system pi, mock model, the dialog extension) runs in this process;
// the server is the real one. The composer opens in the PC's folder, the
// reply streams in, an extension's dialogs are answered, the sidebar groups
// the session under the PC's name, and a PC out of reach marks the session.
// Skipped without pi, Playwright or a build (`npm run build`).
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { UI_EXTENSION, writeMockAgentDir } from "@pi2web/pi-rpc/testing";
import { RunnerIdentity, pairRunner } from "@pi2web/remote-tls";
import { DEFAULT_SETTINGS, Runner, writeSettings } from "@pi2web/runner";
import { countUntil, runEnded, skipE2e as skip, startUi, waitFor, type Ui } from "./e2e-support.ts";

let ui: Ui;
let runner: Runner | undefined;
let root: string;
let deviceId: string;
let pcProject: string;

const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json(); // eslint-disable-line @typescript-eslint/no-explicit-any

async function until<T>(read: () => Promise<T>, what: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 300; i++) {
    const value = await read();
    if (value) return value as NonNullable<T>;
    await new Promise((r) => setTimeout(r, 100));
  }
  return assert.fail(`timed out waiting for ${what}`);
}

const remoteSettings = (enabled: boolean) => ({ body: { enabled, host: "127.0.0.1", port: 0, pairingPort: 0 }, method: "PUT" });

before(async () => {
  if (skip) return;
  ui = await startUi({ reply: () => ["Hello", " from", " the PC"] });
  root = mkdtempSync(join(tmpdir(), "p2w-remote-pc-"));
  const agentDir = join(root, "agent");
  writeMockAgentDir(agentDir, ui.llm.baseUrl);
  mkdirSync(join(agentDir, "extensions"));
  copyFileSync(UI_EXTENSION, join(agentDir, "extensions", "p2w-ui.ts"));
  pcProject = join(root, "work");
  mkdirSync(pcProject);

  assert.equal((await ui.api("/api/remote/settings", remoteSettings(true))).status, 200);
  const invitation = await json(ui.api("/api/remote/invitations", { body: { minutes: 5 } }));
  const runnerDir = join(root, "runner");
  const paired = pairRunner(new RunnerIdentity(runnerDir), { invitation: invitation.invitation, name: "Build box", software: "0.0.0-test", onVerification: () => undefined });
  await until(async () => (await json(ui.api("/api/remote"))).invitations.find((i: { id: string; pending?: unknown }) => i.id === invitation.id)?.pending, "the pairing request");
  assert.equal((await ui.api(`/api/remote/invitations/${invitation.id}/confirm`, { body: {} })).status, 200);
  deviceId = (await paired).deviceId;
  writeSettings(runnerDir, { ...DEFAULT_SETTINGS, folders: [pcProject] });
  runner = new Runner({
    dir: runnerDir,
    software: "0.0.0-test",
    piPath: process.env.P2W_PI_BIN ?? "pi",
    piVersion: "test",
    env: { PATH: process.env.PATH, HOME: root, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
    log: { info() {}, warn() {} },
    backoff: { baseMs: 50, capMs: 200 },
  });
  runner.start();
  await until(async () => (await json(ui.api("/api/remote"))).devices.find((d: { id: string; online: boolean; runner: unknown }) => d.id === deviceId && d.online && d.runner), "the runner");
});

after(async () => {
  if (skip) return;
  await runner?.close();
  await ui.stop();
  rmSync(root, { recursive: true, force: true });
});

test("Settings › Remote: a PC's models and the WireGuard tunnel", { skip, timeout: 120_000 }, async () => {
  const { page, errors } = await ui.openComposer();
  await page.locator("button[aria-label='Settings']").first().click();
  await page.locator('[role="dialog"][aria-label="Settings"] button:has-text("Remote")').first().click();
  const card = page.locator('.remote-card[aria-label="Build box"]');
  const models = card.locator('select[aria-label="Models"]');
  await models.waitFor();
  assert.equal(await models.inputValue(), "own");
  // The test runner is behind this orchestrator's, and not an installed copy: the script to run there by hand.
  const offered = (await json(ui.api("/api/remote"))).maintenance.runner as string;
  await card.locator(`dd:has-text("0.0.0-test → ${offered}") a[download="update-runner.sh"]`).waitFor();
  await card.locator("text=Remote maintenance is off on this PC").waitFor();
  await models.selectOption("orchestrator");
  await until(async () => (await json(ui.api("/api/remote"))).devices.find((d: { id: string; models: string }) => d.id === deviceId)?.models === "orchestrator", "the PC on the orchestrator's models");

  await page.locator('input[aria-label="Endpoint the PCs reach (host:port)"]').fill("home.example.net:51820");
  await page.locator('[role="switch"][aria-label="WireGuard"]').click();
  await page.locator(".remote-wireguard button:has-text('Save')").click();
  await page.locator("text=Download p2w0.conf").waitFor();
  const publicKey = (await json(ui.api("/api/remote"))).wireguard.publicKey as string;
  await page.locator(`code:has-text("${publicKey}")`).waitFor();
  await page.locator('input[aria-label="PC name"]').fill("Far box");
  await page.locator('input[aria-label^="The PC\'s public key"]').fill(publicKey.replace(/^./, publicKey[0] === "A" ? "B" : "A"));
  await page.locator(".remote-peer-add button:has-text('Add')").click();
  await page.locator('.remote-card[aria-label="Far box"] code:has-text("pi2web-runner wireguard setup p2w-wg:")').waitFor();
  assert.deepEqual(errors, []);

  // Back to the start for the next test.
  await ui.api(`/api/remote/devices/${deviceId}/models`, { body: { mode: "own" }, method: "PUT" });
  await ui.api("/api/remote/wireguard", { body: { enabled: false, network: "10.77.0.0/24", listenPort: 51820, endpoint: "home.example.net:51820" }, method: "PUT" });
});

test("a remote PC's session in the real UI: reply, extension dialogs, the PC in the sidebar, disconnected", { skip, timeout: 120_000 }, async () => {
  const cwd = `/@remote/${deviceId}${pcProject}`;
  const { page, errors } = await ui.openComposer(undefined, cwd);
  const input = page.locator("textarea").first();
  await input.fill("hello there");
  await input.press("Enter");
  await waitFor(page, (t) => t.includes("Hello from the PC"), "the streamed reply");
  await runEnded(page);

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
  await dialog.locator("textarea").fill("my note");
  await dialog.locator("button:has-text('Submit')").click();
  await waitFor(page, (t) => t.includes("answers: Green true Ada my note"), "the notification");

  // The sidebar: the PC's folder is a group headed by the PC's name.
  assert.ok((await countUntil(page, ".session-tree-group-device:has-text('Build box')", (n) => n > 0)) > 0, "the PC's name in the sidebar");

  // The PC out of reach: pi works on there, the row says so.
  const { sessions } = await json(ui.api("/api/sessions"));
  const id = (sessions as { id: string; cwd: string }[]).find((s) => s.cwd === cwd)?.id;
  assert.ok(id?.startsWith(`remote.${deviceId}.`));
  assert.equal((await ui.api("/api/remote/settings", remoteSettings(false))).status, 200);
  await until(async () => (await json(ui.api("/api/agent/running"))).remoteDisconnectedSessionIds.includes(id), "the disconnected state");
  await until(async () => (await page.locator(".session-tree-disconnected").count()) > 0, "the disconnected row");
  assert.deepEqual(errors, []);
});
