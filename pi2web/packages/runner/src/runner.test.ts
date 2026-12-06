// The runner's parts without pi: what passes to pi, the allowed folders, the
// local settings, the service files, the control answers and the local socket.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, chmodSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TLSSocket } from "node:tls";
import { fileURLToPath } from "node:url";
import type { ControlRequest } from "@pi2web/remote-protocol";
import { Workspace } from "./workspace.ts";
import { WorkspaceWriter } from "./workspace-write.ts";
import { RunnerIdentity } from "@pi2web/remote-tls";
import { main, piEnv, readInvitation, rootProblem } from "./cli.ts";
import { heldProtected, protectedFolders } from "./protected.ts";
import { refuseCommand } from "./commands.ts";
import { ControlAnswers, type ControlHost } from "./control.ts";
import { checkFolder } from "./folders.ts";
import { LocalControl, askRunner } from "./local.ts";
import { renderService } from "./service.ts";
import { Maintenance } from "./maintenance.ts";
import { DEFAULT_SETTINGS, readSettings, runnerDir, writeSettings } from "./settings.ts";

function scratch(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), "p2w-runner-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("session work passes to pi; paths pi would open or write, unknown commands and the runner's ids do not", () => {
  for (const type of ["prompt", "steer", "abort", "bash", "get_state", "fork", "extension_ui_response", "set_model"]) assert.equal(refuseCommand({ type }), undefined, type);
  assert.match(refuseCommand({ type: "switch_session", sessionPath: "/etc/x.jsonl" }) ?? "", /does not pass switch_session/);
  assert.match(refuseCommand({ type: "export_html", outputPath: "/tmp/x.html" }) ?? "", /export_html/);
  assert.match(refuseCommand({ type: "new_session", parentSession: "/x.jsonl" }) ?? "", /parent session/);
  assert.equal(refuseCommand({ type: "new_session" }), undefined);
  assert.match(refuseCommand({ type: "something_new" }) ?? "", /does not pass/);
  assert.match(refuseCommand({ type: "get_state", id: "p2w-runner-1" }) ?? "", /runner's own/);
});

test("sessions start only inside an allowed folder, links resolved", async (t) => {
  const root = scratch(t);
  const allowed = join(root, "allowed");
  const outside = join(root, "outside");
  mkdirSync(join(allowed, "app"), { recursive: true });
  mkdirSync(outside);
  symlinkSync(outside, join(allowed, "escape"));
  writeFileSync(join(allowed, "file"), "x");
  assert.deepEqual(await checkFolder(join(allowed, "app"), [allowed]), { ok: true, path: join(allowed, "app") });
  assert.equal((await checkFolder(allowed, [allowed])).ok, true);
  assert.match((await checkFolder(join(allowed, "escape"), [allowed]) as { message: string }).message, /not one of the allowed/);
  assert.match((await checkFolder(outside, [allowed]) as { message: string }).message, /not one of the allowed/);
  assert.match((await checkFolder(join(allowed, "gone"), [allowed]) as { message: string }).message, /does not exist/);
  assert.match((await checkFolder(join(allowed, "file"), [allowed]) as { message: string }).message, /does not exist/);
  assert.match((await checkFolder(allowed, []) as { message: string }).message, /No folder is allowed/);
});

test("local settings: sandbox and approvals on, maintenance off from the start; an unreadable file is an error", (t) => {
  const dir = scratch(t);
  assert.deepEqual(readSettings(dir), DEFAULT_SETTINGS);
  assert.equal(DEFAULT_SETTINGS.sandbox && DEFAULT_SETTINGS.approvals && !DEFAULT_SETTINGS.maintenance, true);
  writeSettings(dir, { ...DEFAULT_SETTINGS, folders: ["/srv/a"] });
  assert.deepEqual(readSettings(dir).folders, ["/srv/a"]);
  writeFileSync(join(dir, "runner.json"), "{", { mode: 0o600 });
  assert.throws(() => readSettings(dir), /Fix or remove it/);
  writeFileSync(join(dir, "runner.json"), JSON.stringify({ ...DEFAULT_SETTINGS, sandbox: "no" }), { mode: 0o600 });
  assert.throws(() => readSettings(dir), /unexpected shape/);
  chmodSync(join(dir, "runner.json"), 0o644);
  assert.throws(() => readSettings(dir));

  assert.equal(runnerDir({ P2W_RUNNER_DIR: "/x" }), "/x");
  assert.equal(runnerDir({ HOME: "/h" }, "linux"), "/h/.config/pi2web-runner");
  assert.equal(runnerDir({ HOME: "/h", XDG_CONFIG_HOME: "/c" }, "linux"), "/c/pi2web-runner");
  assert.equal(runnerDir({ HOME: "/h" }, "darwin"), "/h/Library/Application Support/pi2web-runner");
});

test("pi gets the runner's environment without its own variables", () => {
  assert.deepEqual(piEnv({ PATH: "/bin", P2W_RUNNER_DIR: "/x", PI_WEB_X: "1", ANTHROPIC_API_KEY: "k" }), { PATH: "/bin", ANTHROPIC_API_KEY: "k" });
});

test("pair and start refuse root unless the user opts in (orders would run as root)", () => {
  assert.match(rootProblem({}, 0) ?? "", /not as root.*P2W_RUNNER_ALLOW_ROOT=1/);
  assert.equal(rootProblem({ P2W_RUNNER_ALLOW_ROOT: "1" }, 0), undefined);
  assert.equal(rootProblem({ P2W_RUNNER_ALLOW_ROOT: "yes" }, 0) !== undefined, true);
  assert.equal(rootProblem({}, 1000), undefined);
  const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
  const asRoot = spawnSync(process.execPath, [cli, "start"], { env: { PATH: process.env.PATH, P2W_RUNNER_DIR: "/nonexistent/p2w-runner" }, encoding: "utf8" });
  if (process.getuid?.() === 0) {
    assert.equal(asRoot.status, 1);
    assert.match(asRoot.stderr, /not as root/);
  }
});

test("the service files hold this machine's paths, quoted for their format", () => {
  const values = { command: ["/usr/bin/node", "/opt/p2w 50%/cli.ts"], dir: "/home/u/.config/pi2web-runner", path: "/usr/bin:/bin" };
  const unit = renderService("systemd", values);
  assert.match(unit, /^ExecStart="\/usr\/bin\/node" "\/opt\/p2w 50%%\/cli.ts" start$/m);
  assert.match(unit, /^Environment="P2W_RUNNER_SERVICE=systemd"$/m);
  assert.match(unit, /^Environment="P2W_RUNNER_DIR=\/home\/u\/.config\/pi2web-runner"$/m);
  assert.doesNotMatch(unit, /\{\{/);
  const plist = renderService("launchd", { ...values, dir: "/Users/u/a&b" });
  assert.match(plist, /<string>\/Users\/u\/a&amp;b<\/string>/);
  assert.match(plist, /<string>\/Users\/u\/a&amp;b\/runner.log<\/string>/);
  assert.match(plist, /<string>\/usr\/bin\/node<\/string>\n {4}<string>\/opt\/p2w 50%\/cli.ts<\/string>\n {4}<string>start<\/string>/);
  assert.match(plist, /<key>P2W_RUNNER_SERVICE<\/key>\n {4}<string>launchd<\/string>/);
  assert.doesNotMatch(plist, /\{\{/);
  assert.throws(() => renderService("systemd", { ...values, dir: "/x\nExecStartPre=/bin/evil" }), /control character/);
});

function host(dir: string, started: string[]): ControlHost {
  return {
    identity: new RunnerIdentity(dir),
    settings: () => ({ ...DEFAULT_SETTINGS, folders: [dir] }),
    status: () => ({ software: "0", pi: null, platform: "linux", folders: [dir], sessions: [] }),
    sessionsDir: () => Promise.resolve(join(dir, "sessions")),
    workspace: new Workspace({ folders: () => [dir], sessionsDir: () => Promise.resolve(join(dir, "sessions")) }),
    writer: new WorkspaceWriter({ folders: () => [dir], audit: { record() {} } }),
    maintenance: new Maintenance({
      dir,
      settings: () => DEFAULT_SETTINGS,
      piPath: () => undefined,
      env: {},
      audit: new RunnerIdentity(dir).audit,
      receive: () => Promise.reject(new Error("no transfers here")),
      workingSessions: () => 0,
      stopIdleSessions: () => Promise.resolve(),
      installation: () => undefined,
      service: false,
      refreshPi: () => Promise.resolve(),
    }),
    liveSession: () => undefined,
    endingSession: () => false,
    liveSessionCount: () => started.length,
    startSession: (spec) => {
      started.push(spec.id);
      return new Promise((resolve) => setTimeout(resolve, 20));
    },
    stopSession: () => Promise.resolve(false),
    sessionMethod: () => Promise.reject(new Error("no sessions here")),
    models: () => Promise.reject(new Error("no pi here")),
  };
}

const connection = { socket: {} as TLSSocket, pin: "p", minor: 1 };
const request = (id: string, method: string, params: unknown): ControlRequest => ({ type: "request", id, method, params });

test("a request id runs once: a resend after a reconnect gets the first answer", async (t) => {
  const dir = scratch(t);
  const started: string[] = [];
  const answers = new ControlAnswers(host(dir, started));
  const first = answers.answer(request("r1", "session.start", { cwd: dir }), connection);
  const again = answers.answer(request("r1", "session.start", { cwd: dir }), connection);
  assert.deepEqual(await first, await again);
  assert.equal(started.length, 1);
  assert.equal((await first).ok, true);
});

test("control errors name their kind; nothing outside the folders, no method the minor lacks", async (t) => {
  const dir = scratch(t);
  const answers = new ControlAnswers(host(dir, []));
  const error = async (r: ControlRequest, minor = 1) => {
    const answer = await answers.answer(r, { ...connection, minor });
    return answer.ok ? undefined : answer.error.code;
  };
  assert.equal(await error(request("a", "terminal.open", {})), "unsupported_method");
  assert.equal(await error(request("a2", "files.list", { path: dir, hidden: false }), 1), "unsupported_method");
  assert.equal(await error(request("a3", "files.list", { path: "/", hidden: false }), 2), "not_allowed");
  assert.equal(await error(request("b", "session.start", { cwd: "relative" })), "invalid_params");
  assert.equal(await error(request("c", "session.start", { cwd: "/" })), "not_allowed");
  assert.equal(await error(request("d", "device.key", {}), 0), "unsupported_method");
  assert.equal(await error(request("e", "session.stop", { sessionId: "nope" })), "not_found");
  assert.equal(await error(request("f", "session.start", { cwd: dir, sessionId: "missing-id" })), "not_found");
  assert.equal(await error(request("g", "listener.pins", { pins: ["A".repeat(43)] })), "not_allowed");
});

test("the local socket answers its user's commands and keeps a second runner off the folder", async (t) => {
  const dir = scratch(t);
  assert.equal(await askRunner(dir, "status"), undefined, "no runner, no answer");
  const control = new LocalControl(dir);
  const seen: string[] = [];
  await control.listen((cmd) => {
    seen.push(cmd);
    if (cmd === "unpair") throw new Error("not paired");
    return { connection: "connected" };
  });
  t.after(() => control.close());
  assert.deepEqual(await askRunner(dir, "status"), { connection: "connected" });
  await assert.rejects(askRunner(dir, "unpair"), /not paired/);
  await assert.rejects(new LocalControl(dir).listen(() => null), /running already/);
  assert.deepEqual(seen, ["status", "unpair", "status"]);
});

test("pair reads the invitation from stdin, never from an argument (T11.1/7)", async () => {
  const { Readable } = await import("node:stream");
  const prompts: string[] = [];
  assert.equal(await readInvitation(Readable.from(["p2w-inv:abc\nrest"]), (p) => prompts.push(p)), "p2w-inv:abc");
  assert.deepEqual(prompts, [], "no prompt when piped");
  await assert.rejects(readInvitation(Readable.from([""]), () => undefined), /stdin/);
  const root = process.env.P2W_RUNNER_ALLOW_ROOT;
  process.env.P2W_RUNNER_ALLOW_ROOT = "1";
  try {
    await assert.rejects(main(["pair", "p2w-inv:abc", "--folder", "/"]), /not from an argument/);
  } finally {
    if (root === undefined) delete process.env.P2W_RUNNER_ALLOW_ROOT;
    else process.env.P2W_RUNNER_ALLOW_ROOT = root;
  }
});

test("protected folders: the runner's, pi's, the installation, key folders; pairing names those an allowed folder holds", () => {
  const dirs = protectedFolders({ dir: "/h/.config/pi2web-runner", env: { HOME: "/h", PI_CODING_AGENT_SESSION_DIR: "/s" }, installHome: "/h/.local/share/pi2web-runner" });
  assert.deepEqual(dirs, ["/h/.config/pi2web-runner", "/h/.pi/agent", "/h/.ssh", "/h/.gnupg", "/h/.local/share/pi2web-runner", "/s"]);
  assert.deepEqual(heldProtected(["/h/project"], dirs), []);
  assert.deepEqual(heldProtected(["/h"], dirs), dirs.slice(0, 5));
});
