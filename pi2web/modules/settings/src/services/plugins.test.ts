// The Plugins panel's rules without pi: pi's source rules, the update
// check (npm range, git remote, pinned, offline), the switches' settings writes.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compareVersions, configuredVersion, isSourceCheckable } from "./plugin-source.ts";
import { setPackagesDisabled } from "./plugin-toggle.ts";
import { checkPluginUpdates, newestVersion } from "./plugin-updates.ts";

function tempDir(t: { after(fn: () => unknown): void }): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "p2w-plugin-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function files(root: string, entries: Record<string, string>) {
  for (const [path, text] of Object.entries(entries)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

test("sources: pinned npm versions and git refs are not checked", () => {
  assert.equal(isSourceCheckable("npm:foo"), true);
  assert.equal(isSourceCheckable("npm:foo@^1.2.0"), true);
  assert.equal(isSourceCheckable("npm:@scope/foo@1.2.3"), false);
  assert.equal(isSourceCheckable("git:github.com/a/b"), true);
  assert.equal(isSourceCheckable("git:github.com/a/b@v1"), false);
  assert.equal(isSourceCheckable("https://github.com/a/b@abc"), false);
  assert.equal(isSourceCheckable("git@github.com:a/b"), true);
  assert.equal(isSourceCheckable("./local"), false);
  assert.equal(configuredVersion("npm:@scope/foo@1.2.3"), "1.2.3");
  assert.equal(configuredVersion("git:github.com/a/b@v1"), "v1");
});

test("versions compare as semver; npm view's answer gives the newest", () => {
  assert.ok((compareVersions("1.10.0", "1.9.9") ?? 0) > 0);
  assert.ok((compareVersions("1.0.0", "1.0.0-rc.1") ?? 0) > 0);
  assert.ok((compareVersions("1.0.0-rc.10", "1.0.0-rc.9") ?? 0) > 0);
  assert.equal(compareVersions("x", "1.0.0"), undefined);
  assert.equal(newestVersion('"2.0.0"'), "2.0.0");
  assert.equal(newestVersion('["1.2.0","1.10.0","1.9.0"]'), "1.10.0");
  assert.throws(() => newestVersion("{}"));
});

test("update check: npm in the folder with pi's npm command, git against the remote, pinned and offline", async (t) => {
  const dir = tempDir(t);
  files(dir, { "npm/package.json": JSON.stringify({ version: "1.2.0" }) });
  const calls: string[][] = [];
  const runCommand = async (command: string, args: readonly string[], options: { cwd: string }) => {
    calls.push([command, ...args, options.cwd]);
    return '["1.2.0","1.3.0"]';
  };
  const git = async (_cwd: string, args: readonly string[]) =>
    args[0] === "ls-remote" ? "b".repeat(40) + "\trefs/heads/main\n" : args.includes("@{upstream}") ? "origin/main\n" : "a".repeat(40) + "\n";
  const packages = [
    { source: "npm:foo@^1.2.0", scope: "global" as const, installedPath: join(dir, "npm") },
    { source: "git:github.com/a/b", scope: "project" as const, installedPath: dir },
    { source: "npm:foo@1.2.0", scope: "global" as const, installedPath: join(dir, "npm") },
    { source: "npm:bar", scope: "global" as const },
  ];
  const updates = await checkPluginUpdates(packages, { cwd: "/proj", npmCommand: ["pnpm", "--silent"], offline: false, env: {}, runCommand, git });
  assert.deepEqual(updates.map((u) => [u.displayName, u.type, u.state]), [["foo", "npm", "update-available"], ["git:github.com/a/b", "git", "update-available"], ["foo", "npm", "unsupported"], ["bar", "npm", "error"]]);
  assert.deepEqual(calls, [["pnpm", "--silent", "view", "--json", "--", "foo@^1.2.0", "version", "/proj"]]);
  const offline = await checkPluginUpdates(packages.slice(0, 1), { cwd: "/proj", npmCommand: ["npm"], offline: true, env: {}, runCommand, git });
  assert.equal(offline[0]?.state, "error");
});

test("switches: off empties the four lists, on drops them and keeps autoload; untrusted project refused; broken settings reported", async (t) => {
  const dir = tempDir(t);
  const agentDir = join(dir, "agent");
  const cwd = join(dir, "project");
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  const settings = join(agentDir, "settings.json");
  writeFileSync(settings, JSON.stringify({ theme: "dark", packages: ["npm:a", { source: "npm:b", autoload: false }, { source: "npm:c", skills: [] }] }));
  const target = { agentDir, cwd, projectTrusted: false };
  const read = () => JSON.parse(readFileSync(settings, "utf8")) as { theme: string; packages: unknown[] };

  const off = await setPackagesDisabled(target, [{ source: "npm:a", scope: "global" }, { source: "npm:b", scope: "global" }, { source: "npm:c", scope: "global" }, { source: "npm:x", scope: "project" }], true, true);
  assert.deepEqual(off.map((r) => r.error ?? "ok"), ["ok", off[1]?.error, off[2]?.error, "Project resources must be trusted before modifying project plugins"]);
  assert.match(off[1]?.error ?? "", /resource filters/);
  assert.equal(read().theme, "dark");
  assert.deepEqual(read().packages[0], { source: "npm:a", extensions: [], skills: [], prompts: [], themes: [] });

  await setPackagesDisabled(target, [{ source: "npm:b", scope: "global" }], true, false);
  const on = await setPackagesDisabled(target, [{ source: "npm:a", scope: "global" }, { source: "npm:b", scope: "global" }], false, true);
  assert.deepEqual(on.map((r) => r.error), [undefined, undefined]);
  assert.deepEqual(read().packages, ["npm:a", { source: "npm:b", autoload: false }, { source: "npm:c", skills: [] }]);

  writeFileSync(settings, "{ broken");
  const broken = await setPackagesDisabled(target, [{ source: "npm:a", scope: "global" }], true, false);
  assert.match(broken[0]?.error ?? "", /not valid JSON/);
  assert.equal(readFileSync(settings, "utf8"), "{ broken");
});
