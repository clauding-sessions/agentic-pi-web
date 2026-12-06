// The runner archive and the maintenance scripts, run with the system's sh
// and tar in temporary homes: the same content gives the same bytes, a
// changed script installs nothing, a staged version that does not start well
// leaves the old one running, and update-pi.sh checks npm's package.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { buildRunnerArchive } from "./archive.ts";
import { failedUpdate, findInstallation, onTrial, staged } from "./install.ts";
import { piScript, runnerScript } from "./scripts.ts";
import { writeTar } from "./tar.ts";

const root = mkdtempSync(join(tmpdir(), "p2w-scripts-"));
after(() => rmSync(root, { recursive: true, force: true }));
const archive = buildRunnerArchive({ version: "1.0.0-a" });

function home(name: string) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: dir, P2W_RUNNER_HOME: join(dir, "install"), P2W_BIN_DIR: join(dir, "bin"), P2W_RUNNER_DIR: join(dir, "runner"), P2W_RUNNER_ALLOW_ROOT: "1" };
  const run = (file: string, args: string[] = [], extra: NodeJS.ProcessEnv = {}) => {
    const result = spawnSync("sh", [file, ...args], { env: { ...env, ...extra }, encoding: "utf8" });
    return { code: result.status, out: `${result.stdout}${result.stderr}` };
  };
  const write = (fileName: string, bytes: Buffer | string) => {
    const file = join(dir, fileName);
    writeFileSync(file, bytes);
    return file;
  };
  return { dir, env, run, write, install: join(dir, "install") };
}

test("tar entries are ustar, sorted, with a fixed time, and refuse unsafe paths", () => {
  const tar = writeTar([
    { type: "file", path: "b/x.txt", data: Buffer.from("hi") },
    { type: "dir", path: "b" },
    { type: "symlink", path: "a", target: "b/x.txt" },
  ]);
  assert.equal(tar.length % 512, 0);
  assert.equal(tar.subarray(0, 1).toString(), "a");
  assert.equal(tar.subarray(257, 262).toString(), "ustar");
  assert.equal(tar.subarray(512, 514).toString(), "b/");
  assert.throws(() => writeTar([{ type: "file", path: "../etc/passwd" }]), /Unsafe/);
  assert.throws(() => writeTar([{ type: "file", path: "/etc/passwd" }]), /Unsafe/);
});

test("the archive holds the runner and what it needs, the same bytes for the same content", () => {
  const again = buildRunnerArchive({ version: "1.0.0-a" });
  assert.equal(again.sha256, archive.sha256);
  const named = buildRunnerArchive();
  assert.match(named.version, /^\d+\.\d+\.\d+\+[0-9a-f]{8}$/);
  const listing = gunzipSync(archive.bytes).toString("latin1");
  for (const path of ["pi2web-runner/packages/runner/src/cli.ts", "pi2web-runner/node_modules/zod/package.json", "pi2web-runner/packages/bridge/src/index.ts"]) {
    assert.ok(listing.includes(path), path);
  }
  assert.ok(!listing.includes(".test.ts"));
  assert.ok(!/node_modules\/zod\/[^\0]*\.d\.ts/.test(listing));
});

test("install-runner.sh installs, a changed archive is refused, update-runner.sh stages and the trial confirms", () => {
  const pc = home("pc");
  const install = runnerScript("install-runner.sh", archive);
  const done = pc.run(pc.write("install-runner.sh", install.bytes), ["--no-service"]);
  assert.equal(done.code, 0, done.out);
  assert.equal(readlinkSync(join(pc.install, "current")), "versions/1.0.0-a");
  const launcher = join(pc.install, "bin", "pi2web-runner");
  assert.equal(spawnSync(launcher, ["version"], { env: pc.env, encoding: "utf8" }).stdout.trim(), "1.0.0-a");
  assert.equal(readlinkSync(join(pc.dir, "bin", "pi2web-runner")), launcher);
  const unit = spawnSync(launcher, ["service", "systemd"], { env: pc.env, encoding: "utf8" }).stdout;
  assert.match(unit, new RegExp(`^ExecStart="${launcher}" start$`, "m"));

  // One base64 character changed inside the archive: the SHA-256 no longer matches.
  const newer = runnerScript("update-runner.sh", buildRunnerArchive({ version: "1.0.1-b" }));
  const text = newer.bytes.toString("utf8");
  const at = text.indexOf("__P2W_ARCHIVE__\n") + 200;
  const tampered = text.slice(0, at) + (text[at] === "A" ? "B" : "A") + text.slice(at + 1);
  const refused = pc.run(pc.write("tampered.sh", tampered));
  assert.equal(refused.code, 1);
  assert.match(refused.out, /does not match its SHA-256/);
  assert.equal(existsSync(join(pc.install, "versions", "1.0.1-b")), false);
  assert.equal(existsSync(join(pc.install, "next")), false);

  const staging = pc.run(pc.write("update-runner.sh", newer.bytes), ["--from-runner"]);
  assert.equal(staging.code, 0, staging.out);
  assert.equal(readlinkSync(join(pc.install, "next")), "versions/1.0.1-b");
  assert.equal(readlinkSync(join(pc.install, "current")), "versions/1.0.0-a");
  const old = findInstallation(join(pc.install, "versions", "1.0.0-a", "packages", "runner", "src", "cli.ts"));
  assert.ok(old);
  assert.equal(staged(old), "1.0.1-b");

  // A start that does not reach an orchestrator (not paired): the trial confirms on its own.
  const started = spawnSync(launcher, ["start"], { env: pc.env, encoding: "utf8", timeout: 4_000 });
  assert.match(started.stdout, /1\.0\.1-b is now the current version/);
  assert.equal(readlinkSync(join(pc.install, "current")), "versions/1.0.1-b");
  assert.equal(existsSync(join(pc.install, "next")), false);
  assert.equal(existsSync(join(pc.install, "trying")), false);

  const same = pc.run(join(pc.dir, "update-runner.sh"));
  assert.equal(same.code, 0);
  assert.match(same.out, /installed already/);
  const twice = pc.run(join(pc.dir, "install-runner.sh"), ["--no-service"]);
  assert.equal(twice.code, 1);
  assert.match(twice.out, /1\.0\.1-b is installed already; update it with update-runner.sh/);
});

test("a staged version that stops before it confirms is dropped: the old one starts again and reports it", () => {
  const pc = home("rollback");
  assert.equal(pc.run(pc.write("install-runner.sh", runnerScript("install-runner.sh", archive).bytes), ["--no-service"]).code, 0);
  // A version that starts and fails (update-runner.sh would not stage one that does not start at all).
  const broken = join(pc.install, "versions", "9.9.9-broken", "packages", "runner", "src");
  mkdirSync(broken, { recursive: true });
  writeFileSync(join(broken, "cli.ts"), 'console.log("broken"); process.exit(3);\n');
  symlinkSync("versions/9.9.9-broken", join(pc.install, "next"));
  const launcher = join(pc.install, "bin", "pi2web-runner");

  const first = spawnSync(launcher, ["start"], { env: pc.env, encoding: "utf8" });
  assert.equal(first.status, 3);
  assert.equal(readFileSync(join(pc.install, "trying"), "utf8").trim(), "9.9.9-broken");
  const brokenInstall = findInstallation(join(broken, "cli.ts"));
  assert.ok(brokenInstall && onTrial(brokenInstall));

  // The service starts it again: the launcher goes back to the current version.
  const second = spawnSync(launcher, ["start"], { env: pc.env, encoding: "utf8", timeout: 4_000 });
  assert.doesNotMatch(second.stdout, /broken/);
  assert.equal(readlinkSync(join(pc.install, "current")), "versions/1.0.0-a");
  assert.equal(existsSync(join(pc.install, "next")), false);
  const current = findInstallation(join(pc.install, "versions", "1.0.0-a", "packages", "runner", "src", "cli.ts"));
  assert.ok(current);
  assert.equal(failedUpdate(current), "9.9.9-broken");
});

test("update-pi.sh installs pi's package only if npm's file matches the SHA-256", () => {
  const pc = home("pi");
  const bin = join(pc.dir, "fake-bin");
  const prefix = join(pc.dir, "npm-global");
  mkdirSync(join(prefix, "bin"), { recursive: true });
  mkdirSync(bin);
  const tarball = Buffer.from("pretend this is pi's package");
  writeFileSync(join(pc.dir, "pi.tgz"), tarball);
  // npm: `prefix -g`, `pack` (copies the tarball), `install -g` (puts a pi that reports the version).
  writeFileSync(
    join(bin, "npm"),
    `#!/bin/sh
case "$1" in
  prefix) echo '${prefix}' ;;
  pack) cp '${join(pc.dir, "pi.tgz")}' "$4/earendil-works-pi-coding-agent-2.0.0.tgz" ;;
  install) printf '#!/bin/sh\\necho 2.0.0\\n' > '${join(prefix, "bin", "pi")}'; chmod 755 '${join(prefix, "bin", "pi")}'; echo "$@" > '${join(pc.dir, "npm-install-args")}' ;;
esac
`,
  );
  chmodSync(join(bin, "npm"), 0o755);
  // node without the system's pi beside it.
  symlinkSync(process.execPath, join(bin, "node"));
  const env = { PATH: `${bin}:${join(prefix, "bin")}:/usr/bin:/bin` };
  const right = createHash("sha256").update(tarball).digest("hex");

  const wrong = pc.run(pc.write("wrong.sh", piScript({ version: "2.0.0", sha256: "0".repeat(64) }).bytes), [], env);
  assert.equal(wrong.code, 1);
  assert.match(wrong.out, /does not match its SHA-256/);
  assert.equal(existsSync(join(prefix, "bin", "pi")), false);

  const good = pc.run(pc.write("update-pi.sh", piScript({ version: "2.0.0", sha256: right }).bytes), [], env);
  assert.equal(good.code, 0, good.out);
  assert.match(good.out, /pi 2\.0\.0 is installed/);
  assert.match(readFileSync(join(pc.dir, "npm-install-args"), "utf8"), /install -g --ignore-scripts/);
  assert.match(pc.run(join(pc.dir, "update-pi.sh"), [], env).out, /installed already/);

  // A pi that npm did not install is left alone.
  const elsewhere = join(pc.dir, "other-bin");
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, "pi"), "#!/bin/sh\necho 1.0.0\n");
  chmodSync(join(elsewhere, "pi"), 0o755);
  const foreign = pc.run(pc.write("update-pi-3.sh", piScript({ version: "3.0.0", sha256: right }).bytes), [], { PATH: `${elsewhere}:${env.PATH}` });
  assert.equal(foreign.code, 1);
  assert.match(foreign.out, /was not installed with this npm/);
  assert.throws(() => piScript({ version: "1.0'; rm -rf ~", sha256: right }), /Invalid/);
});

test("without a new enough Node.js the install script says how to get it on this system (T12.7/3)", () => {
  const pc = home("old-node");
  const install = pc.write("install-runner.sh", runnerScript("install-runner.sh", archive).bytes);
  const old = pc.write("node", "#!/bin/sh\n[ \"$1\" = --version ] && echo v18.0.0\nexit 1\n");
  chmodSync(old, 0o755);
  const { code, out } = pc.run(install, ["--no-service"], { P2W_NODE: old });
  assert.notEqual(code, 0);
  assert.match(out, /Node\.js v18\.0\.0 is too old/);
  assert.match(out, process.platform === "darwin" ? /Homebrew/ : /Install it (with|from)/);
});
