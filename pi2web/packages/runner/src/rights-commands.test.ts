// `pi2web-runner sandbox` and `approvals` without a running service: they
// change runner.json, and what a session's bridge is told follows it.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { approvalsCommand, sandboxCommand } from "./rights-commands.ts";
import { readSettings, sandboxGrants } from "./settings.ts";

function setup(t: { after(fn: () => void): void }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "p2w-runner-rights-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "runner");
  const lines: string[] = [];
  return { root, dir, lines, say: (text: string) => void lines.push(text) };
}

test("sandbox and approvals switch on and off here; a bad word is refused", async (t) => {
  const { dir, lines, say } = setup(t);
  await sandboxCommand(dir, [], say);
  assert.match(lines.at(-1) ?? "", /sandbox is on/);
  await sandboxCommand(dir, ["off"], say);
  assert.equal(readSettings(dir).sandbox, false);
  assert.match(lines.at(-1) ?? "", /next start/);
  await approvalsCommand(dir, ["off"], say);
  assert.equal(readSettings(dir).approvals, false);
  await approvalsCommand(dir, ["on"], say);
  assert.equal(readSettings(dir).approvals, true);
  await assert.rejects(sandboxCommand(dir, ["maybe"], say), /on or off/);
  await assert.rejects(approvalsCommand(dir, ["on", "off"], say), /on or off/);
});

test("sandbox folders: added through links, read or --write, removed even once gone; the grants follow", async (t) => {
  const { root, dir, lines, say } = setup(t);
  const data = join(root, "data");
  const file = join(root, "config.txt");
  mkdirSync(data);
  writeFileSync(file, "x\n");
  await sandboxCommand(dir, ["folders", "add", data, "--write"], say);
  await sandboxCommand(dir, ["folders", "add", file], say);
  await sandboxCommand(dir, ["folders", "add", data], say);
  assert.deepEqual(readSettings(dir).sandboxFolders, [
    { path: file, access: "read" },
    { path: data, access: "read" },
  ]);
  assert.match(lines.at(-1) ?? "", /read +.*data/);
  await assert.rejects(sandboxCommand(dir, ["folders", "add", join(root, "missing")], say), /does not exist/);
  await assert.rejects(sandboxCommand(dir, ["folders", "add", data, "--all"], say), /--write/);
  rmSync(data, { recursive: true });
  await sandboxCommand(dir, ["folders", "remove", data], say);
  assert.deepEqual(readSettings(dir).sandboxFolders, [{ path: file, access: "read" }]);

  assert.deepEqual(sandboxGrants(readSettings(dir)), { folders: [{ path: file, access: "read" }], outsideTools: "ask" });
  await sandboxCommand(dir, ["outside-tools", "allow"], say);
  assert.equal(sandboxGrants(readSettings(dir)).outsideTools, "allow");
  await assert.rejects(sandboxCommand(dir, ["outside-tools", "never"], say), /ask or allow/);
});
