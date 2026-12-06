import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  fileToolBlock,
  findLauncher,
  latestSandboxSetting,
  probe,
  SANDBOX_OFF,
  sandboxArgv,
  sandboxEnv,
  sandboxPolicy,
  seatbeltProfile,
  shellLine,
  shellQuote,
  type SandboxPolicy,
} from "./index.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "p2w-sandbox-")));
after(() => rmSync(root, { recursive: true, force: true }));
const home = join(root, "home");
const agentDir = join(home, ".pi", "agent");
const project = join(root, "work", "project");
mkdirSync(join(home, ".ssh"), { recursive: true });
mkdirSync(agentDir, { recursive: true });
mkdirSync(project, { recursive: true });
writeFileSync(join(home, ".ssh", "id_test"), "secret key\n");
writeFileSync(join(agentDir, "auth.json"), "{}\n");
symlinkSync(join(home, ".ssh"), join(project, "keys"));
// Granted folders, all in the hidden home: one to read, one to write, a read-only one inside it.
const docs = join(home, "docs");
const out = join(home, "out");
const outFixed = join(out, "fixed");
const state = join(home, "state");
mkdirSync(outFixed, { recursive: true });
mkdirSync(docs, { recursive: true });
mkdirSync(state, { recursive: true });
writeFileSync(join(docs, "note.txt"), "a note\n");
writeFileSync(join(state, "secrets.json"), "{}\n");
const grantedPolicy = (platform: "linux" | "darwin" = "linux"): SandboxPolicy =>
  sandboxPolicy({
    cwd: project,
    home,
    agentDir,
    extraHidden: [],
    extraProtected: [state],
    network: false,
    platform,
    folders: [
      { path: docs, access: "read" },
      { path: outFixed, access: "read" },
      { path: out, access: "write" },
      { path: "/", access: "write" },
      { path: join(root, "missing"), access: "write" },
      { path: home, access: "read" },
    ],
  });

const policyFor = (cwd: string, network = false): SandboxPolicy =>
  sandboxPolicy({ cwd, home, agentDir, extraHidden: [], network, platform: "linux" });

test("the policy refuses folders that would hand over the home or pi's folder", () => {
  for (const cwd of [home, root, "/", agentDir, join(agentDir, "sessions")]) {
    mkdirSync(cwd, { recursive: true });
    assert.throws(() => policyFor(cwd), /project folder/, cwd);
  }
  assert.throws(() => sandboxPolicy({ cwd: "relative", home, agentDir, extraHidden: [], network: false, platform: "linux" }), /absolute/);
  assert.throws(() => sandboxPolicy({ cwd: `${project}\nx`, home, agentDir, extraHidden: [], network: false, platform: "linux" }), /absolute/);
});

test("the policy hides homes, pi's folder, temp and /run; the project stays writable", () => {
  const policy = policyFor(project);
  assert.equal(policy.cwd, project);
  assert.ok(policy.hidden.includes(home) || policy.hidden.some((dir) => home.startsWith(`${dir}/`)), "home hidden");
  assert.ok(policy.hidden.includes("/tmp"), "/tmp hidden");
  // Nested folders are left out: the outer one hides them.
  assert.equal(policy.hidden.some((a) => policy.hidden.some((b) => a !== b && a.startsWith(`${b}/`))), false);
});

test("pi's file tools: writes only in the project, nothing hidden is read, no search from above a hidden folder", () => {
  const policy = policyFor(project);
  const block = (tool: string, path?: string) => fileToolBlock(policy, tool, path, project);
  assert.equal(block("write", "src/a.ts"), undefined);
  assert.equal(block("edit", join(project, "a.ts")), undefined);
  assert.match(block("write", "/usr/local/x") ?? "", /only change files inside the project/);
  assert.match(block("write", "../outside.txt") ?? "", /only change files inside the project/);
  // A link in the project does not lead out.
  assert.match(block("write", "keys/new") ?? "", /only change/);
  assert.match(block("read", "keys/id_test") ?? "", /hidden/);
  assert.match(block("read", join(home, ".ssh", "id_test")) ?? "", /hidden/);
  assert.match(block("read", "~/.ssh/id_test") ?? "", /hidden/);
  assert.match(block("read", `@${agentDir}/auth.json`) ?? "", /hidden/);
  assert.equal(block("read", "/etc/hostname"), undefined);
  assert.equal(block("read", "README.md"), undefined);
  assert.match(block("find", "/") ?? "", /hidden/);
  assert.match(block("grep", root) ?? "", /hidden/);
  assert.equal(block("ls"), undefined);
  assert.equal(block("grep", "/usr/share"), undefined);
  assert.equal(block("bash", "/etc"), undefined, "not a file tool");
});

test("granted folders: missing ones and / left out, shortest first; protected folders stay hidden inside them", () => {
  const policy = grantedPolicy();
  assert.deepEqual(policy.folders, [
    { path: home, access: "read" },
    { path: out, access: "write" },
    { path: docs, access: "read" },
    { path: outFixed, access: "read" },
  ]);
  assert.deepEqual(policy.protected, [state, agentDir].sort((a, b) => a.length - b.length));
  const block = (tool: string, path?: string) => fileToolBlock(policy, tool, path, project);
  assert.equal(block("read", join(docs, "note.txt")), undefined);
  assert.equal(block("write", join(out, "a.txt")), undefined);
  assert.match(block("write", join(docs, "a.txt")) ?? "", /granted for writing/);
  assert.match(block("write", join(outFixed, "a.txt")) ?? "", /granted for writing/, "the inner folder decides");
  assert.match(block("read", join(state, "secrets.json")) ?? "", /hidden/, "Pi2Web's state stays hidden in a granted home");
  assert.match(block("read", join(agentDir, "auth.json")) ?? "", /hidden/);
  assert.match(block("grep", home) ?? "", /hidden/, "a search from the home would walk into pi's folder");
  assert.equal(block("grep", docs), undefined);
  // A project that holds a protected folder is refused.
  assert.throws(() => sandboxPolicy({ cwd: root, home: join(root, "elsewhere"), agentDir: join(root, "pi"), extraHidden: [], extraProtected: [state], network: false, platform: "linux" }), /project folder/);
  const profile = seatbeltProfile(grantedPolicy("darwin"), "/t");
  assert.ok(profile.indexOf(`(allow file-read* file-write* (subpath "${out}"))`) < profile.indexOf(`(deny file-write* (subpath "${outFixed}"))`), profile);
  assert.ok(profile.indexOf(`(deny file-read* file-write* (subpath "${state}")`) > profile.indexOf(`(subpath "${outFixed}")`), profile);
});

test("the session setting: newest valid entry wins, off without one", () => {
  const entry = (data: unknown) => ({ type: "custom", customType: "pi2web:sandbox", data });
  assert.deepEqual(latestSandboxSetting([]), SANDBOX_OFF);
  assert.deepEqual(latestSandboxSetting([entry({ version: 1, enabled: true, network: false }), entry({ version: 2, enabled: false })]), { enabled: true, network: false });
  assert.deepEqual(latestSandboxSetting([entry({ version: 1, enabled: true, network: false }), entry({ version: 1, enabled: false, network: true })]), { enabled: false, network: true });
  // A session's own folders (T8.1/9): kept when valid; an entry with a bad one does not count.
  const folders = [{ path: "/data", access: "write" }];
  assert.deepEqual(latestSandboxSetting([entry({ version: 1, enabled: true, network: false, folders })]), { enabled: true, network: false, folders });
  assert.deepEqual(latestSandboxSetting([entry({ version: 1, enabled: true, network: false, folders: [] })]), { enabled: true, network: false });
  assert.deepEqual(latestSandboxSetting([entry({ version: 1, enabled: true, network: false }), entry({ version: 1, enabled: false, network: true, folders: [{ path: "rel", access: "write" }] })]), { enabled: true, network: false });
});

test("commands get a short environment: no keys, no agent sockets; proxies only with network", () => {
  const host = { PATH: "/usr/bin", HOME: home, ANTHROPIC_API_KEY: "sk-x", SSH_AUTH_SOCK: "/run/x", https_proxy: "http://p:1", LC_ALL: "C", GITHUB_TOKEN: "t" };
  const off = sandboxEnv(host, { network: false, tmpDir: "/tmp", shell: "/bin/bash" });
  assert.deepEqual(Object.keys(off).sort(), ["HOME", "LC_ALL", "PATH", "PI_SANDBOX", "SHELL", "TMPDIR"]);
  assert.equal(sandboxEnv(host, { network: true, tmpDir: "/tmp", shell: "/bin/bash" }).https_proxy, "http://p:1");
});

test("a command becomes one shell line that execs the sandbox; quoting holds", () => {
  assert.equal(shellQuote("it's"), `'it'\\''s'`);
  const argv = sandboxArgv({ platform: "linux", program: "/usr/bin/bwrap" }, policyFor(project), { PATH: "/usr/bin" }, "echo 'hi' && rm -rf x", "/tmp");
  assert.equal(argv[0], "/usr/bin/bwrap");
  assert.deepEqual(argv.slice(-3).slice(1), ["-c", "echo 'hi' && rm -rf x"]);
  assert.ok(argv.includes("--unshare-all") && !argv.includes("--share-net") && argv.includes("--clearenv"));
  assert.ok(sandboxArgv({ platform: "linux", program: "/usr/bin/bwrap" }, policyFor(project, true), {}, "true", "/tmp").includes("--share-net"));
  const line = shellLine(argv);
  const echoed = spawnSync("/bin/sh", ["-c", line.replace(/^exec '\/usr\/bin\/bwrap'/, "exec printf '%s\\n'")], { encoding: "utf8" });
  assert.equal(echoed.stdout.trim().split("\n").at(-1), "echo 'hi' && rm -rf x");
});

test("the macOS profile: writes denied but in the project and its temp, hidden folders denied, unix sockets denied", () => {
  const policy = sandboxPolicy({ cwd: project, home, agentDir, extraHidden: [], network: false, platform: "darwin" });
  const profile = seatbeltProfile(policy, "/private/var/folders/x/T/p2w-sbx");
  assert.ok(profile.includes(`(deny file-read* file-write* (subpath "${home}")`), profile);
  assert.ok(profile.indexOf("(deny file-write*)") < profile.indexOf(`(allow file-read* file-write* (subpath "${project}")`));
  assert.match(profile, /\(deny network\*\)/);
  assert.match(profile, /\(deny network-outbound \(remote unix-socket\)\)/);
  assert.match(seatbeltProfile({ ...policy, network: true }, "/t"), /mDNSResponder/);
});

const launcher = findLauncher(process.platform, process.env.PATH);
const skipReal = launcher?.platform === "linux" ? false : "bubblewrap not installed";

test("real bubblewrap: ~/.ssh and pi's folder are not readable, the project is writable, the network is off", { skip: skipReal }, async () => {
  const policy = policyFor(project);
  const started = await probe(launcher!, policy, "/tmp");
  if (!started.ok) return assert.fail(started.reason);
  const run = (command: string, p = policy) => {
    const [program, ...args] = sandboxArgv(launcher!, p, { PATH: "/usr/bin:/bin", HOME: home }, command, "/tmp");
    return spawnSync(program!, args, { encoding: "utf8" });
  };
  assert.notEqual(run(`cat ${shellQuote(join(home, ".ssh", "id_test"))}`).status, 0, "~/.ssh hidden");
  assert.notEqual(run(`cat ${shellQuote(join(agentDir, "auth.json"))}`).status, 0, "pi's folder hidden");
  assert.notEqual(run("cat keys/id_test").status, 0, "a link out of the project leads nowhere");
  assert.equal(run("echo made > made.txt && cat made.txt").stdout.trim(), "made");
  assert.notEqual(run("touch /usr/p2w-sandbox-test").status, 0, "the system is read-only");
  assert.equal(run("env").stdout.includes("ANTHROPIC"), false);
  const ifaces = run("cat /proc/net/dev").stdout;
  assert.equal(/^\s*(eth|en|wl)/m.test(ifaces), false, ifaces);
  // Granted folders: read here, write there, the inner read-only one wins, Pi2Web's state hidden again.
  const granted = grantedPolicy();
  assert.equal(run(`cat ${shellQuote(join(docs, "note.txt"))}`, granted).stdout, "a note\n");
  assert.notEqual(run(`touch ${shellQuote(join(docs, "x"))}`, granted).status, 0, "a read folder is read-only");
  assert.equal(run(`echo w > ${shellQuote(join(out, "w.txt"))} && cat ${shellQuote(join(out, "w.txt"))}`, granted).stdout, "w\n");
  assert.notEqual(run(`touch ${shellQuote(join(outFixed, "x"))}`, granted).status, 0, "the inner read-only folder wins");
  assert.notEqual(run(`cat ${shellQuote(join(state, "secrets.json"))}`, granted).status, 0, "protected inside a granted folder");
  assert.notEqual(run(`cat ${shellQuote(join(agentDir, "auth.json"))}`, granted).status, 0);
  assert.equal(run("echo made > made2.txt && cat made2.txt", granted).stdout.trim(), "made", "the project stays writable");
  // Without the sandbox the same read works: the difference is the sandbox.
  assert.equal(spawnSync("cat", [join(home, ".ssh", "id_test")], { encoding: "utf8" }).stdout, "secret key\n");
});
