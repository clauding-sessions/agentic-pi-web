import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { findLauncher } from "@pi2web/sandbox";
import type { ExtensionApi, ToolCallEvent } from "./pi-api.ts";
import { SessionSandbox } from "./sandbox.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "p2w-bridge-sandbox-")));
after(() => rmSync(root, { recursive: true, force: true }));
const project = join(root, "project");
mkdirSync(project);

function fakePi(active: string[]) {
  const entries: { customType: string; data: unknown }[] = [];
  const registered: string[] = [];
  const pi = {
    appendEntry: (customType: string, data: unknown) => entries.push({ customType, data }),
    getActiveTools: () => [...active],
    setActiveTools: (names: string[]) => active.splice(0, active.length, ...names),
    // pi activates a tool it registers.
    registerTool: (tool: { name: string }) => {
      registered.push(tool.name);
      if (!active.includes(tool.name)) active.push(tool.name);
    },
    getSettings: () => ({}),
  } as unknown as ExtensionApi;
  return { pi, entries, registered, active };
}

const piTools = () =>
  Promise.resolve({
    createBashToolDefinition: () => ({ name: "bash" }),
    createLocalBashOperations: () => ({ exec: () => Promise.resolve({ exitCode: 0 }) }),
  });
const noGrants = () => Promise.resolve({ folders: [], hidden: [] });
const options = (grants: () => Promise<unknown> = noGrants) => ({ grants, loadPi: piTools });
const call = (toolName: string, input: unknown): ToolCallEvent => ({ type: "tool_call", toolCallId: "c1", toolName, input });
const entry = (data: unknown) => ({ type: "custom", customType: "pi2web:sandbox", data });

test("a folder the sandbox cannot protect is refused and nothing is recorded", async () => {
  const { pi, entries } = fakePi(["read", "bash"]);
  const sandbox = new SessionSandbox(pi, options());
  await sandbox.load([], homedir(), undefined);
  await assert.rejects(sandbox.set({ enabled: true, network: false }), (error: Error) => /project folder|not installed/.test(error.message));
  assert.deepEqual(entries, []);
  assert.deepEqual(sandbox.status(), { enabled: false, network: true, state: "off" });
  await assert.rejects(sandbox.set({ enabled: "yes" }), /true or false/);
});

test("a session recorded as sandboxed whose sandbox cannot start refuses bash, `!` and the file tools", async () => {
  const { pi } = fakePi(["read", "bash"]);
  const sandbox = new SessionSandbox(pi, options());
  await sandbox.load([entry({ version: 1, enabled: true, network: false })], homedir(), undefined);
  assert.equal(sandbox.status().state, "unavailable");
  for (const tool of ["bash", "read", "write", "ls"]) assert.ok(sandbox.toolCallBlock(call(tool, { path: "x", command: "ls" }), homedir()), tool);
  assert.equal(sandbox.toolCallBlock(call("mcp__x__y", {}), homedir()), undefined, "not a tool the sandbox covers");
  const bang = sandbox.userBash();
  assert.ok(bang && "result" in bang && bang.result.exitCode === 1);
  // Off: nothing is in the way.
  await sandbox.load([], project, undefined);
  assert.equal(sandbox.toolCallBlock(call("bash", { command: "ls" }), project), undefined);
  assert.equal(sandbox.userBash(), undefined);
});

const skip = findLauncher(process.platform, process.env.PATH) ? false : "no sandbox program installed";

test("turning it on replaces bash without activating it, records the choice, and gates file paths", { skip }, async () => {
  const { pi, entries, registered, active } = fakePi(["read", "grep"]);
  const sandbox = new SessionSandbox(pi, options());
  await sandbox.load([], project, undefined);
  const status = await sandbox.set({ enabled: true, network: false });
  assert.deepEqual(status, { enabled: true, network: false, state: "on" });
  assert.deepEqual(registered, ["bash"]);
  assert.deepEqual(active, ["read", "grep"], "a Read-only pin gets no bash back");
  assert.deepEqual(entries, [{ customType: "pi2web:sandbox", data: { version: 1, enabled: true, network: false } }]);
  assert.match(sandbox.toolCallBlock(call("read", { path: join(homedir(), ".ssh", "id_rsa") }), project) ?? "", /hidden/);
  assert.equal(sandbox.toolCallBlock(call("write", { path: "a.txt" }), project), undefined);
  assert.equal(sandbox.toolCallBlock(call("bash", { command: "ls" }), project), undefined);
  const bang = sandbox.userBash();
  assert.ok(bang && "operations" in bang);
  await sandbox.set({ enabled: false, network: true });
  assert.deepEqual(registered, ["bash"], "registered once");
});

test("a session recorded as sandboxed starts sandboxed: its commands run, they are not refused", { skip }, async () => {
  const { pi } = fakePi(["read", "bash"]);
  const sandbox = new SessionSandbox(pi, options());
  await sandbox.load([entry({ version: 1, enabled: true, network: false })], project, undefined);
  assert.deepEqual(await sandbox.current(), { enabled: true, network: false, state: "on" });
  assert.equal(sandbox.toolCallBlock(call("bash", { command: "ls" }), project), undefined);
});

test("granted folders come from the server; without its answer the sandbox does not start", { skip }, async () => {
  const shared = join(root, "shared");
  const notes = join(root, "notes");
  mkdirSync(shared);
  mkdirSync(notes);
  let grants: unknown = { folders: [{ path: shared, access: "write" }, { path: notes, access: "read" }], hidden: [] };
  const { pi } = fakePi(["read", "write"]);
  const sandbox = new SessionSandbox(pi, options(() => (grants === "down" ? Promise.reject(new Error("down")) : Promise.resolve(grants))));
  await sandbox.load([], project, undefined);
  await sandbox.set({ enabled: true, network: false });
  assert.equal(sandbox.toolCallBlock(call("write", { path: join(shared, "a.txt") }), project), undefined);
  assert.match(sandbox.toolCallBlock(call("write", { path: join(notes, "a.txt") }), project) ?? "", /granted for writing/);
  assert.equal(sandbox.toolCallBlock(call("read", { path: join(notes, "a.txt") }), project), undefined);
  // The list changes: a refresh sets the sandbox up again with it.
  grants = { folders: [], hidden: [], writableSensitive: [join(homedir(), ".gitconfig")] };
  assert.equal((await sandbox.refresh()).state, "on");
  assert.match(sandbox.toolCallBlock(call("write", { path: join(shared, "a.txt") }), project) ?? "", /granted for writing/);
  // No answer, or one it cannot use: unavailable, every covered tool refused.
  for (const bad of ["down", { folders: [{ path: "relative", access: "write" }], hidden: [] }, { folders: [{ path: shared, access: "all" }], hidden: [] }, { folders: [], hidden: [], writableSensitive: ["relative"] }]) {
    grants = bad;
    const status = await sandbox.refresh();
    assert.equal(status.state, "unavailable", JSON.stringify(bad));
    assert.match(status.reason ?? "", /folder settings/);
    assert.ok(sandbox.toolCallBlock(call("read", { path: "README.md" }), project));
  }
  await assert.rejects(sandbox.set({ enabled: true, network: true }), /folder settings/);
});

test("a required sandbox is on whatever the session says, and cannot be turned off", async () => {
  const { pi, entries } = fakePi(["read", "bash"]);
  const sandbox = new SessionSandbox(pi, { ...options(), required: true });
  // An entry that turned it off (written by any extension) does not count.
  await sandbox.load([entry({ version: 1, enabled: false, network: true })], homedir(), undefined);
  assert.equal(sandbox.status().enabled, true);
  // Here it cannot start (no bwrap, or the home as project): tools are refused, never run unsandboxed.
  assert.ok(sandbox.toolCallBlock(call("bash", { command: "ls" }), homedir()));
  await assert.rejects(sandbox.set({ enabled: false, network: true }), /requires the sandbox/);
  assert.deepEqual(entries, []);
  await sandbox.load([entry({ version: 1, enabled: true, network: false })], homedir(), undefined);
  assert.equal(sandbox.status().network, false, "the session's network choice stays");
});

test("tools outside the sandbox are asked about while it is on, unless the server's settings let them run", { skip }, async () => {
  let grants: unknown = { folders: [], hidden: [] };
  const sandbox = new SessionSandbox(fakePi(["read"]).pi, options(() => Promise.resolve(grants)));
  await sandbox.load([], project, undefined);
  assert.equal(sandbox.asksBeforeOutside(), false, "off: nothing asked");
  await sandbox.set({ enabled: true, network: false });
  assert.equal(sandbox.asksBeforeOutside(), true, "the default asks");
  grants = { folders: [], hidden: [], outsideTools: "allow" };
  await sandbox.refresh();
  assert.equal(sandbox.asksBeforeOutside(), false);
  grants = { folders: [], hidden: [], outsideTools: "sometimes" };
  assert.equal((await sandbox.refresh()).state, "unavailable");
});

test("a session's own folders: recorded with the choice, kept when only on/off changes, granted on top of the server's", { skip }, async () => {
  const mine = join(root, "mine");
  mkdirSync(mine, { recursive: true });
  const { pi, entries } = fakePi(["read", "write"]);
  const sandbox = new SessionSandbox(pi, options());
  await sandbox.load([], project, undefined);
  const status = await sandbox.set({ enabled: true, network: false, folders: [{ path: mine, access: "write" }] });
  assert.deepEqual(status, { enabled: true, network: false, state: "on", folders: [{ path: mine, access: "write" }] });
  assert.equal(sandbox.toolCallBlock(call("write", { path: join(mine, "a.txt") }), project), undefined);
  assert.deepEqual(entries.at(-1)?.data, { version: 1, enabled: true, network: false, folders: [{ path: mine, access: "write" }] });
  // On/off alone keeps them; an empty list takes them back.
  assert.deepEqual((await sandbox.set({ enabled: true, network: true })).folders, [{ path: mine, access: "write" }]);
  assert.equal((await sandbox.set({ enabled: true, network: true, folders: [] })).folders, undefined);
  assert.match(sandbox.toolCallBlock(call("write", { path: join(mine, "a.txt") }), project) ?? "", /granted for writing/);
  await assert.rejects(sandbox.set({ enabled: true, network: true, folders: [{ path: "relative", access: "write" }] }), /absolute path/);
  // A new start reads them from the session.
  await sandbox.load([entry({ version: 1, enabled: true, network: false, folders: [{ path: mine, access: "read" }] })], project, undefined);
  assert.deepEqual(sandbox.status().folders, [{ path: mine, access: "read" }]);
  assert.match(sandbox.toolCallBlock(call("write", { path: join(mine, "a.txt") }), project) ?? "", /granted for writing/);
  assert.equal(sandbox.toolCallBlock(call("read", { path: join(mine, "a.txt") }), project), undefined);
});
