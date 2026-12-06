import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileToolBlock, findLauncher, sandboxArgv, sandboxPolicy, seatbeltProfile, sensitivePaths, shellQuote, within, type SandboxPolicy } from "./index.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "p2w-sensitive-")));
after(() => rmSync(root, { recursive: true, force: true }));
const home = join(root, "home");
const agentDir = join(root, "pi-agent");
const project = join(root, "project");
const notes = join(home, "notes");
for (const dir of [join(home, ".ssh"), join(home, ".docker"), notes, agentDir, project]) mkdirSync(dir, { recursive: true });
writeFileSync(join(home, ".bashrc"), "# start\n");
writeFileSync(join(home, ".docker", "docker.sock"), "");
// ~/.gitconfig does not exist: the home's top level is locked so it cannot be made.

const policyWith = (access: "read" | "write", writableSensitive: string[] = [], platform: "linux" | "darwin" = "linux"): SandboxPolicy =>
  sandboxPolicy({ cwd: project, home, agentDir, extraHidden: [], network: false, platform, folders: [{ path: home, access }], writableSensitive });

test("sensitive places: start files, keys and tool folders read-only, socket folders hidden", () => {
  const linux = sensitivePaths(home, "linux");
  assert.ok(linux.some((place) => place.path === join(home, ".bashrc") && place.kind === "readOnly"));
  assert.ok(linux.some((place) => place.path === "/run" && place.kind === "socket"));
  assert.equal(linux.some((place) => place.path.endsWith("LaunchAgents")), false);
  assert.ok(sensitivePaths(home, "darwin").some((place) => place.path === join(home, "Library/LaunchAgents")));
});

test("mounted drives and served data are hidden", () => {
  const policy = sandboxPolicy({ cwd: project, home, agentDir, extraHidden: [], network: false, platform: "linux" });
  for (const dir of ["/mnt", "/media", "/srv"].filter(existsSync)) assert.ok(policy.hidden.some((hidden) => within(realpathSync(dir), hidden)), dir);
});

test("a home granted for writing: its sensitive places read-only (existing or not), its socket folder hidden", () => {
  const policy = policyWith("write");
  for (const name of [".bashrc", ".ssh", ".gitconfig", ".local/bin"]) assert.ok(policy.readOnly.includes(join(home, name)), name);
  assert.ok(policy.protected.includes(join(home, ".docker")));
  assert.equal(policy.protected.includes("/run"), false, "a socket folder outside every grant is hidden anyway");
  const locked = policy.locked.find((entry) => entry.dir === home);
  assert.ok(locked && locked.children.includes(notes) && locked.children.includes(join(home, ".bashrc")), JSON.stringify(policy.locked));
  const block = (tool: string, path: string) => fileToolBlock(policy, tool, path, project);
  assert.equal(block("write", join(notes, "a.txt")), undefined);
  assert.match(block("write", join(home, ".bashrc")) ?? "", /stay read-only/);
  assert.match(block("edit", join(home, ".ssh", "authorized_keys")) ?? "", /stay read-only/);
  assert.match(block("write", join(home, ".gitconfig")) ?? "", /stay read-only/);
  assert.equal(block("read", join(home, ".bashrc")), undefined, "still readable");
  assert.match(block("read", join(home, ".docker", "docker.sock")) ?? "", /hidden/);
  const profile = seatbeltProfile(policyWith("write", [], "darwin"), "/t");
  assert.ok(profile.indexOf(`(deny file-write* (subpath "${join(home, ".bashrc")}")`) > profile.indexOf(`(allow file-read* file-write* (subpath "${home}"))`), profile);
});

test("a home granted for reading needs no read-only places; freed places are writable or reachable", () => {
  const read = policyWith("read");
  assert.deepEqual([read.readOnly, read.locked], [[], []]);
  const freed = policyWith("write", [join(home, ".gitconfig"), join(home, ".docker")]);
  assert.equal(freed.readOnly.includes(join(home, ".gitconfig")), false);
  assert.equal(freed.protected.includes(join(home, ".docker")), false);
  assert.equal(fileToolBlock(freed, "read", join(home, ".docker", "docker.sock"), project), undefined);
});

const launcher = findLauncher(process.platform, process.env.PATH);
const skipReal = launcher?.platform === "linux" ? false : "bubblewrap not installed";

test("real bubblewrap: a writable home keeps its start files, keys and sockets", { skip: skipReal }, () => {
  const policy = policyWith("write");
  const run = (command: string) => {
    if (!launcher) throw new Error("no launcher");
    const [program, ...args] = sandboxArgv(launcher, policy, { PATH: "/usr/bin:/bin", HOME: home }, command, "/tmp");
    if (!program) throw new Error("no program");
    return spawnSync(program, args, { encoding: "utf8" });
  };
  const at = (name: string) => shellQuote(join(home, name));
  assert.equal(run(`echo n > ${at("notes/n.txt")} && cat ${at("notes/n.txt")}`).stdout, "n\n", "an entry of the home keeps the grant");
  assert.notEqual(run(`echo x >> ${at(".bashrc")}`).status, 0, "a start file stays read-only");
  assert.equal(run(`cat ${at(".bashrc")}`).stdout, "# start\n");
  assert.notEqual(run(`touch ${at(".ssh/authorized_keys")}`).status, 0, "keys stay read-only");
  assert.notEqual(run(`echo x > ${at(".gitconfig")}`).status, 0, "a missing start file cannot be made");
  assert.equal(existsSync(join(home, ".gitconfig")), false);
  assert.notEqual(run(`ls ${at(".docker/docker.sock")}`).status, 0, "the socket folder is hidden");
  assert.equal(run("echo p > p.txt && cat p.txt").stdout, "p\n", "the project stays writable");
});
