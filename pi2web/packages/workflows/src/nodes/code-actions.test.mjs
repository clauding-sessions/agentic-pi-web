import "../../test-support/hermetic-env.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// 04 (Code) and 05 P4 actions: both languages and modes, return formats, console, timeout, memory
// limit with a fresh worker afterwards, syntax errors, python_unavailable; Execute Command, Read/
// Write Files with the allow-list, Git.
const root = mkdtempSync(join(tmpdir(), "pi-web-workflow-code-"));
const agentDir = join(root, "agent");
const project = join(root, "project");
const outside = join(root, "outside");
mkdirSync(project, { recursive: true });
mkdirSync(outside, { recursive: true });
test.after(() => rmSync(root, { recursive: true, force: true }));
import { createWorkflowService } from "../service.ts";
import { closeJavaScriptPool } from "../code/js-runner.ts";
import { pythonAvailability } from "../code/py-runner.ts";
import { WorkflowError } from "../errors.ts";
// Only `project` is an allowed folder.
const assertCwdAllowed = async (cwd) => {
  if (!cwd.startsWith(project)) throw new WorkflowError("cwd_not_allowed", `Pi2Web may not work in "${cwd}"`);
};
// The server's session actions (T9.2/T9.3) stand behind host.sessions; here a fake with one session.
const fakeSessions = new Map([["session-1", { name: "", pinned: false, markdown: "## User\n\nHello there\n\n## Assistant\n\nGeneral Kenobi" }]]);
const session = (id) => {
  const entry = fakeSessions.get(id);
  if (!entry) throw new WorkflowError("not_found", `Session ${id} was not found`);
  return entry;
};
const sessions = {
  stats: async (id) => ({ messages: session(id).markdown.split("## ").length - 1 }),
  markdown: async (id) => ({ markdown: session(id).markdown, messageCount: 2, omittedMessages: 0 }),
  exportHtml: async (id) => ({ html: `<html>${session(id).markdown}</html>`, fileName: `pi-session-${id}.html` }),
  rename: async (id, name) => {
    session(id).name = name;
  },
  setUiState: async (id, flag) => {
    Object.assign(session(id), flag);
  },
};
const service = createWorkflowService({ agentDir, host: { assertCwdAllowed, sessions }, startTriggers: false });
test.after(async () => {
  closeJavaScriptPool();
  await service.close();
});

async function runNode(type, parameters, input = [{}]) {
  const workflow = service.store.create({
    name: type,
    nodes: [
      { id: "s", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "n", name: "Node", type, typeVersion: 1, position: [200, 0], parameters },
    ],
    connections: { Start: { main: [[{ node: "Node", type: "main", index: 0 }]] } },
  });
  const run = service.run({ workflow, mode: "manual", triggerNode: "Start", triggerItems: input.map((json) => ({ json })) });
  const [summary, result] = await Promise.all([run.done, run.result]);
  const nodeRun = result.runData.Node?.[0];
  return { summary, run: nodeRun, json: (nodeRun?.data?.main?.[0] ?? []).map((item) => item.json), items: nodeRun?.data?.main?.[0] ?? [] };
}

test("JavaScript: all items or each item, return formats, console, $(), errors", async () => {
  let out = await runNode("core.code", { language: "javaScript", mode: "runOnceForAllItems", jsCode: "console.log('count', $input.all().length);\nreturn $input.all().map((item) => ({ double: item.json.n * 2, start: $('Start').all().length }));" }, [{ n: 1 }, { n: 2 }]);
  assert.equal(out.summary.status, "success", out.summary.errorMessage);
  assert.deepEqual(out.json, [{ double: 2, start: 2 }, { double: 4, start: 2 }]);
  assert.deepEqual(out.run.metadata.console, ["count 2"]);
  out = await runNode("core.code", { language: "javaScript", mode: "runOnceForEachItem", jsCodeEach: "await new Promise((r) => setTimeout(r, 5));\nreturn { json: { n: $json.n + 1, at: $itemIndex } };" }, [{ n: 1 }, { n: 5 }]);
  assert.deepEqual(out.json, [{ n: 2, at: 0 }, { n: 6, at: 1 }]);
  out = await runNode("core.code", { language: "javaScript", jsCode: "return 5;" });
  assert.equal(out.run.error.code, "code_invalid_return");
  out = await runNode("core.code", { language: "javaScript", jsCode: "const = 1;" });
  assert.equal(out.run.error.code, "code_syntax_error");
  out = await runNode("core.code", { language: "javaScript", jsCode: "console.log('before');\nthrow new Error('boom');" });
  assert.equal(out.run.error.code, "code_runtime_error");
  assert.match(out.run.error.message, /boom/);
  assert.deepEqual(out.run.metadata.console, ["before"]);
  out = await runNode("core.code", { language: "javaScript", jsCode: "return require('fs').readdirSync('/');" });
  assert.match(out.run.error.message, /not allowed/);
  // The sandbox has no process or host globals.
  out = await runNode("core.code", { language: "javaScript", jsCode: "return [{ p: typeof process, g: typeof globalThis.require }];" });
  assert.deepEqual(out.json, [{ p: "undefined", g: "function" }]);
  out = await runNode("core.code", { language: "javaScript", jsCode: "return [{ names: $jmespath($input.all(), '[].json.n') }];" }, [{ n: 1 }, { n: 2 }]);
  assert.deepEqual(out.json, [{ names: [1, 2] }]);
});

test("JavaScript: a timeout and a heap overflow end the node; the next run gets a fresh worker", async () => {
  let out = await runNode("core.code", { language: "javaScript", jsCode: "while (true) {}", timeoutMs: 300 });
  assert.equal(out.run.error.code, "code_timeout");
  out = await runNode("core.code", { language: "javaScript", jsCode: "const list = []; while (true) list.push(new Array(1e6).fill(1));", timeoutMs: 60_000 });
  assert.equal(out.run.error.code, "code_memory_exceeded");
  out = await runNode("core.code", { language: "javaScript", jsCode: "return [{ ok: true }];" });
  assert.deepEqual(out.json, [{ ok: true }]);
});

test("Python: all items, each item, print, errors, limits", { skip: !pythonAvailability().ok }, async () => {
  let out = await runNode("core.code", { language: "python", mode: "runOnceForAllItems", pythonCode: "print('hello', len(_input.all()))\nreturn [{'double': item['json']['n'] * 2, 'start': len(_node('Start').all())} for item in _input.all()]" }, [{ n: 1 }, { n: 2 }]);
  assert.equal(out.summary.status, "success", out.summary.errorMessage);
  assert.deepEqual(out.json, [{ double: 2, start: 2 }, { double: 4, start: 2 }]);
  assert.deepEqual(out.run.metadata.console, ["hello 2"]);
  out = await runNode("core.code", { language: "python", mode: "runOnceForEachItem", pythonCode: "return {'n': _json['n'] + _itemIndex}" }, [{ n: 1 }, { n: 5 }]);
  assert.deepEqual(out.json, [{ n: 1 }, { n: 6 }]);
  out = await runNode("core.code", { language: "python", pythonCode: "x = = 1" });
  assert.equal(out.run.error.code, "code_syntax_error");
  out = await runNode("core.code", { language: "python", pythonCode: "raise ValueError('nope')" });
  assert.equal(out.run.error.code, "code_runtime_error");
  assert.match(out.run.error.message, /ValueError: nope \[line 1\]/);
  out = await runNode("core.code", { language: "python", pythonCode: "while True:\n    pass", timeoutMs: 500 });
  assert.equal(out.run.error.code, "code_timeout");
});

test("Python is reported unavailable when the interpreter is missing", async () => {
  const before = process.env.P2W_WORKFLOW_PYTHON;
  const { runPython } = await import("../code/py-runner.ts");
  // The availability is cached per process: a direct run with a missing interpreter fails the same way.
  process.env.P2W_WORKFLOW_PYTHON = join(root, "no-python");
  try {
    await assert.rejects(runPython({ code: "return []", mode: "runOnceForAllItems", items: [], context: {} }, 1000, new AbortController().signal), (error) => error.code === "python_unavailable" || error.code === "code_runtime_error");
  } finally {
    if (before === undefined) delete process.env.P2W_WORKFLOW_PYTHON;
    else process.env.P2W_WORKFLOW_PYTHON = before;
  }
});

test("Execute Command runs in an allowed folder, fails on a non-zero exit, refuses other folders", async () => {
  let out = await runNode("core.executeCommand", { cwd: project, command: "echo hi && pwd && echo $GREETING", env: { values: [{ name: "GREETING", value: "hello" }] } });
  assert.equal(out.summary.status, "success", out.summary.errorMessage);
  assert.equal(out.json[0].exitCode, 0);
  assert.match(out.json[0].stdout, /hi\n.*project\nhello/);
  out = await runNode("core.executeCommand", { cwd: project, command: "echo bad >&2; exit 3" });
  assert.equal(out.run.error.code, "command_failed");
  assert.match(out.run.error.description, /bad/);
  out = await runNode("core.executeCommand", { cwd: outside, command: "echo no" });
  assert.equal(out.run.error.code, "cwd_not_allowed");
});

test("Read/Write Files stay inside allowed folders and skip symlinks out of them", async () => {
  writeFileSync(join(project, "a.txt"), "alpha");
  writeFileSync(join(project, "b.txt"), "beta");
  writeFileSync(join(outside, "secret.txt"), "secret");
  symlinkSync(join(outside, "secret.txt"), join(project, "link.txt"));
  let out = await runNode("core.readWriteFiles", { operation: "read", fileSelector: join(project, "*.txt") });
  assert.equal(out.summary.status, "success", out.summary.errorMessage);
  assert.deepEqual(out.json.map((row) => row.fileName).sort(), ["a.txt", "b.txt"]);
  assert.equal(Buffer.from(out.items.find((item) => item.json.fileName === "a.txt").binary.data.data, "base64").toString(), "alpha");
  out = await runNode("core.readWriteFiles", { operation: "read", fileSelector: join(outside, "*.txt") });
  assert.equal(out.run.error.code, "cwd_not_allowed");
  // Write: a file made by Convert to File lands on disk.
  const workflow = service.store.create({
    name: "write",
    nodes: [
      { id: "s", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "c", name: "Csv", type: "core.convertToFile", typeVersion: 1, position: [200, 0], parameters: { operation: "csv" } },
      { id: "w", name: "Write", type: "core.readWriteFiles", typeVersion: 1, position: [400, 0], parameters: { operation: "write", fileName: join(project, "out", "rows.csv") } },
      { id: "x", name: "Escape", type: "core.readWriteFiles", typeVersion: 1, position: [600, 0], parameters: { operation: "write", fileName: join(project, "link.txt") } },
    ],
    connections: { Start: { main: [[{ node: "Csv", type: "main", index: 0 }]] }, Csv: { main: [[{ node: "Write", type: "main", index: 0 }]] }, Write: { main: [[{ node: "Escape", type: "main", index: 0 }]] } },
  });
  const run = service.run({ workflow, mode: "manual", triggerNode: "Start", triggerItems: [{ json: { a: 1 } }] });
  const [, result] = await Promise.all([run.done, run.result]);
  assert.equal(readFileSync(join(project, "out", "rows.csv"), "utf8"), "a\r\n1\r\n");
  // Writing through the symlink to the outside folder is refused.
  assert.equal(result.runData.Escape[0].error.code, "cwd_not_allowed");
  assert.equal(readFileSync(join(outside, "secret.txt"), "utf8"), "secret");
});

test("Git: status, add, commit, log, branch", async () => {
  const repo = join(project, "repo");
  mkdirSync(repo);
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo, env });
  execFileSync("git", ["config", "user.email", "t@example.invalid"], { cwd: repo });
  execFileSync("git", ["config", "user.name", "t"], { cwd: repo });
  writeFileSync(join(repo, "f.txt"), "x");
  let out = await runNode("pi.git", { repository: repo, operation: "status" });
  assert.equal(out.summary.status, "success", out.summary.errorMessage);
  assert.equal(out.json[0].clean, false);
  assert.equal(out.json[0].files[0].path, "f.txt");
  await runNode("pi.git", { repository: repo, operation: "add", paths: "." });
  out = await runNode("pi.git", { repository: repo, operation: "commit", message: "first" });
  assert.match(out.json[0].sha, /^[0-9a-f]{40}$/);
  out = await runNode("pi.git", { repository: repo, operation: "log", limit: 5 });
  assert.equal(out.json[0].commits[0].subject, "first");
  out = await runNode("pi.git", { repository: repo, operation: "createBranch", branch: "feature" });
  assert.equal(out.json[0].branch, "feature");
  out = await runNode("pi.git", { repository: repo, operation: "checkout", branch: "--orphan" });
  assert.match(out.run.error.message, /may not start/);
});

test("Git: a token reaches git as an Authorization header through the environment, not the command line", async () => {
  const { gitAuthEnvironment } = await import("./git.ts");
  assert.deepEqual(gitAuthEnvironment(undefined, {}), {});
  const env = gitAuthEnvironment({ user: "me", token: "s3cret-token" }, { GIT_CONFIG_COUNT: "1" });
  assert.equal(env.GIT_CONFIG_COUNT, "2");
  assert.equal(env.GIT_CONFIG_KEY_1, "http.extraHeader");
  assert.equal(env.GIT_CONFIG_VALUE_1, `Authorization: Basic ${Buffer.from("me:s3cret-token").toString("base64")}`);
  const { execFileSync } = await import("node:child_process");
  const seen = execFileSync("git", ["config", "--get", "http.extraHeader"], { env: { ...process.env, ...gitAuthEnvironment({ token: "abc" }, {}) } }).toString().trim();
  assert.equal(seen, `Authorization: Basic ${Buffer.from("x-access-token:abc").toString("base64")}`);
});

test("Pi Session reads stats and the transcript, renames and pins a session through the host", async () => {
  const sessionId = "session-1";
  let out = await runNode("pi.session", { operation: "getTranscript", sessionId });
  assert.equal(out.summary.status, "success", out.summary.errorMessage);
  assert.match(out.json[0].markdown, /Hello there[\s\S]*General Kenobi/);
  out = await runNode("pi.session", { operation: "getStats", sessionId });
  assert.equal(out.json[0].sessionId, sessionId);
  assert.equal(out.json[0].messages, 2);
  out = await runNode("pi.session", { operation: "exportHtml", sessionId });
  assert.equal(out.summary.status, "success", out.summary.errorMessage);
  assert.equal(out.items[0].binary.data.mimeType, "text/html");
  assert.match(out.items[0].binary.data.fileName, /^pi-session-.*\.html$/);
  out = await runNode("pi.session", { operation: "rename", sessionId, name: "Renamed by a workflow" });
  assert.equal(out.summary.status, "success", out.summary.errorMessage);
  assert.equal(fakeSessions.get(sessionId).name, "Renamed by a workflow");
  out = await runNode("pi.session", { operation: "pin", sessionId });
  assert.equal(out.json[0].pinned, true);
  assert.equal(fakeSessions.get(sessionId).pinned, true);
  out = await runNode("pi.session", { operation: "getStats", sessionId: "missing" });
  assert.equal(out.run.error.code, "not_found");
});

test("W3: both languages say the code runs with the files and network of the server's user", async () => {
  const { codeNode } = await import("./code.ts");
  for (const name of ["jsCode", "jsCodeEach", "pythonCode"]) {
    const property = codeNode.properties.find((entry) => entry.name === name);
    assert.match(property?.hint ?? "", /files and network of the Pi2Web user/, name);
  }
  // The `vm` context is no boundary: a host function's constructor reaches the worker's realm.
  const { runJavaScript } = await import("../code/js-runner.ts");
  const out = await runJavaScript({
    code: "const p = console.log.constructor('return process')();\nreturn [{ json: { fs: typeof p.getBuiltinModule('fs').readFileSync, env: Object.keys(p.env).length } }];",
    mode: "runOnceForAllItems", items: [{ json: {} }], context: { outputs: {} }, allowModules: [],
  }, 5000, new AbortController().signal);
  assert.deepEqual(out.result, [{ json: { fs: "function", env: 0 } }]);
});
