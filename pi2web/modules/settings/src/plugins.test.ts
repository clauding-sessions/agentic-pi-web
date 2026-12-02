// The Plugins panel's rules without pi: what a package holds (manifest,
// conventional folders, settings filters), pi's source rules, the update
// check (npm range, git remote, pinned, offline), the switches' settings writes.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parsePiList } from "./plugin-list.ts";
import { packageResources, topLevelExtensions } from "./plugin-resources.ts";
import { compareVersions, configuredVersion, isSourceCheckable, packageIdentity } from "./plugin-source.ts";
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

const names = (found: { path: string; enabled: boolean }[], root: string) => found.filter((r) => r.enabled).map((r) => r.path.slice(root.length + 1)).sort();

test("conventional folders: extension files and index folders, skill folders, prompts and themes", (t) => {
  const root = tempDir(t);
  files(root, {
    "package.json": JSON.stringify({ name: "p" }),
    "extensions/a.ts": "", "extensions/b/index.ts": "", "extensions/c/helper.ts": "", "extensions/.hidden.ts": "",
    "skills/one/SKILL.md": "", "skills/one/nested/SKILL.md": "", "skills/two/deep/SKILL.md": "", "skills/top.md": "",
    "prompts/x.md": "", "prompts/sub/y.md": "", "prompts/node_modules/z.md": "",
    "themes/t.json": "",
  });
  const found = packageResources(root);
  assert.deepEqual(names(found.extensions, root), ["extensions/a.ts", "extensions/b/index.ts"]);
  assert.deepEqual(names(found.skills, root), ["skills/one/SKILL.md", "skills/top.md", "skills/two/deep/SKILL.md"]);
  assert.deepEqual(names(found.prompts, root), ["prompts/sub/y.md", "prompts/x.md"]);
  assert.deepEqual(names(found.themes, root), ["themes/t.json"]);
});

test("a pi manifest replaces the folders: globs, exclusions, types it leaves out are empty", (t) => {
  const root = tempDir(t);
  files(root, {
    "package.json": JSON.stringify({ pi: { extensions: ["./src/ext.ts"], prompts: ["./res/*.md", "!./res/old.md"] } }),
    "src/ext.ts": "", "res/a.md": "", "res/old.md": "", "skills/s/SKILL.md": "", "extensions/ignored.ts": "",
  });
  const found = packageResources(root);
  assert.deepEqual(names(found.extensions, root), ["src/ext.ts"]);
  assert.deepEqual(names(found.prompts, root), ["res/a.md"]);
  assert.deepEqual(found.skills, []);
});

test("settings filters: [] none, plain and ! globs, + and - exact paths; autoload false names only its own", (t) => {
  const root = tempDir(t);
  files(root, { "extensions/a.ts": "", "extensions/b.ts": "", "extensions/legacy.ts": "", "skills/s/SKILL.md": "", "prompts/p.md": "" });
  const found = packageResources(root, { extensions: ["extensions/*.ts", "!extensions/legacy.ts", "-extensions/b.ts"], skills: [] });
  assert.deepEqual(names(found.extensions, root), ["extensions/a.ts"]);
  assert.equal(found.extensions.length, 3);
  assert.deepEqual(names(found.skills, root), []);
  assert.deepEqual(names(found.prompts, root), ["prompts/p.md"]);
  const forced = packageResources(root, { extensions: ["!*.ts", "+extensions/legacy.ts"] });
  assert.deepEqual(names(forced.extensions, root), ["extensions/legacy.ts"]);
  const delta = packageResources(root, { autoload: false, extensions: ["-extensions/a.ts"] });
  assert.deepEqual(delta.extensions.map((r) => [r.path.slice(root.length + 1), r.enabled]), [["extensions/a.ts", false]]);
  assert.deepEqual(delta.prompts, []);
});

test("top-level extensions: discovered, listed paths, switched by the settings' overrides", (t) => {
  const base = tempDir(t);
  files(base, { "extensions/a.ts": "", "extensions/b.ts": "", "elsewhere/c.ts": "" });
  const found = topLevelExtensions(base, ["-extensions/b.ts", "elsewhere/c.ts", "builtin:mcp"], base);
  assert.deepEqual(found.map((r) => [r.path.slice(base.length + 1), r.enabled]).sort(), [["elsewhere/c.ts", true], ["extensions/a.ts", true], ["extensions/b.ts", false]]);
});

test("pi list's text: sections, sources, installed paths; a missing install has no path", () => {
  const out = "User packages:\n  ../pkg (filtered)\n    /a/pkg\n  npm:gone@1.0.0\n\nProject packages:\n  ../../pkg\n    /a/pkg\n";
  assert.deepEqual(parsePiList(out), {
    global: [{ display: "../pkg (filtered)", installedPath: "/a/pkg" }, { display: "npm:gone@1.0.0" }],
    project: [{ display: "../../pkg", installedPath: "/a/pkg" }],
  });
  assert.deepEqual(parsePiList("No packages installed.\n"), { global: [], project: [] });
});

test("sources: pinned npm versions and git refs are not checked; identity as pi has it", () => {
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
  assert.equal(packageIdentity("npm:foo@1", "/x", "/h"), packageIdentity("npm:foo", "/y", "/h"));
  assert.equal(packageIdentity("git:github.com/a/b@v1", "/x", "/h"), packageIdentity("https://github.com/a/b.git", "/y", "/h"));
  assert.equal(packageIdentity("git@github.com:a/b", "/x", "/h"), packageIdentity("ssh://git@github.com/a/b", "/y", "/h"));
  assert.equal(packageIdentity("../pkg", "/a/agent", "/h"), packageIdentity("../../pkg", "/a/project/.pi", "/h"));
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
  const asked: string[][] = [];
  const git = {
    read: async (_cwd: string, args: readonly string[]) =>
      args[0] === "config" ? "https://github.com/a/b.git\n" : args.includes("@{upstream}") ? "origin/main\n" : "a".repeat(40) + "\n",
    remoteHead: async (url: string, ref: string) => {
      asked.push([url, ref]);
      return "b".repeat(40);
    },
  };
  const packages = [
    { source: "npm:foo@^1.2.0", scope: "global" as const, installedPath: join(dir, "npm") },
    { source: "git:github.com/a/b", scope: "project" as const, installedPath: dir },
    { source: "npm:foo@1.2.0", scope: "global" as const, installedPath: join(dir, "npm") },
    { source: "npm:bar", scope: "global" as const },
  ];
  const updates = await checkPluginUpdates(packages, { cwd: "/proj", npmCommand: ["pnpm", "--silent"], offline: false, env: {}, runCommand, git });
  assert.deepEqual(updates.map((u) => [u.displayName, u.type, u.state]), [["foo", "npm", "update-available"], ["git:github.com/a/b", "git", "update-available"], ["foo", "npm", "unsupported"], ["bar", "npm", "error"]]);
  assert.deepEqual(calls, [["pnpm", "--silent", "view", "--json", "--", "foo@^1.2.0", "version", "/proj"]]);
  assert.deepEqual(asked, [["https://github.com/a/b.git", "refs/heads/main"]], "the remote is asked by URL, outside the clone");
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
