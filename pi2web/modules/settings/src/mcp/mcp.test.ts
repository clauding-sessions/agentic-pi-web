// Settings › MCP's rules without pi (Pi Web's mcp-config-file, mcp-undo,
// mcp-add, mcp-json-error and fresh-folder tests, taken over): the writer's
// bytes and refusals, undo, the add checks, a parse error that quotes no
// secret, and how far trusting a fresh folder would reach.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { FileScope } from "@pi2web/files";
import { TrustStore } from "@pi2web/pi-config";
import { prepareMcpAdd } from "./add.ts";
import { insertMcpServer, McpConfigWriteError, removeMcpServer, setMcpServerEnabledInProject, setMcpServerExposure, setMcpServersEnabled } from "./config-file.ts";
import { jsonErrorMessage, mcpConfigKey } from "./files.ts";
import { loopbackCallback } from "./sign-in.ts";
import { freshFolderTrustBreadth } from "./trust-fresh.ts";
import { holdRemovedEntry, returnRemovedEntry, takeRemovedEntry } from "./undo.ts";

function tempDir(t: { after(fn: () => unknown): void }): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "p2w-mcp-unit-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const scopeOf = (root: string): FileScope => ({ allows: async (path: string) => path === root || path.startsWith(`${root}/`), roots: async () => [root] }) as unknown as FileScope;

test("the writer keeps pi's bytes: indentation, defaults deleted, overrides keep them, other keys kept", async (t) => {
  const agentDir = tempDir(t);
  const path = join(agentDir, "mcp.json");
  writeFileSync(path, '{\n\t"other": 1,\n\t"mcpServers": {\n\t\t"a": { "command": "x", "enabled": false, "custom": true }\n\t}\n}\n');
  const target = { scope: "global" as const, agentDir };
  const on = await setMcpServersEnabled(target, ["a", "gone"], true);
  assert.deepEqual(on.value.map((o) => o.outcome), ["changed", "missing"]);
  assert.equal(readFileSync(path, "utf8"), '{\n\t"other": 1,\n\t"mcpServers": {\n\t\t"a": {\n\t\t\t"command": "x",\n\t\t\t"custom": true\n\t\t}\n\t}\n}\n');
  assert.equal((await setMcpServersEnabled(target, ["a"], true)).written, false);
  await setMcpServerExposure(target, "a", "direct");
  assert.equal(JSON.parse(readFileSync(path, "utf8")).mcpServers.a.exposure, "direct");
  await setMcpServerExposure(target, "a", "codemode");
  assert.equal("exposure" in JSON.parse(readFileSync(path, "utf8")).mcpServers.a, false);
  // A server named `__proto__` is a key like any other.
  await insertMcpServer(target, "__proto__", { command: "y" });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(path, "utf8")).mcpServers), ["a", "__proto__"]);
  await assert.rejects(insertMcpServer(target, "a", { command: "z" }), (error: unknown) => error instanceof McpConfigWriteError && error.reason === "name-taken");
  const removed = await removeMcpServer(target, "a");
  await insertMcpServer(target, "a", removed.value.entry, removed.value.index);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(path, "utf8")).mcpServers), ["a", "__proto__"]);
});

test("a file the writer cannot parse is left as it is; a project file only through the link rule", async (t) => {
  const root = tempDir(t);
  const agentDir = join(root, "agent");
  mkdirSync(agentDir);
  writeFileSync(join(agentDir, "mcp.json"), "{ 'single': 'quoted-secret' }");
  await assert.rejects(setMcpServersEnabled({ scope: "global", agentDir }, ["x"], true), (error: unknown) => {
    assert.ok(error instanceof McpConfigWriteError && error.reason === "unparsable");
    assert.doesNotMatch(error.message, /quoted-secret/);
    return true;
  });
  assert.equal(readFileSync(join(agentDir, "mcp.json"), "utf8"), "{ 'single': 'quoted-secret' }");
  const project = join(root, "project");
  mkdirSync(join(project, ".pi"), { recursive: true });
  writeFileSync(join(root, "outside.json"), "{}");
  symlinkSync(join(root, "outside.json"), join(project, ".pi", "mcp.json"));
  await assert.rejects(insertMcpServer({ scope: "project", cwd: project, fileScope: scopeOf(project) }, "x", { command: "x" }), (error: unknown) => error instanceof McpConfigWriteError && error.reason === "link-outside");
  rmSync(join(project, ".pi", "mcp.json"));
  // An override in the project keeps `enabled: true` written, since it replaces the global value.
  const projectTarget = { scope: "project" as const, cwd: project, fileScope: scopeOf(project) };
  await setMcpServerEnabledInProject(projectTarget, "shared", false);
  await setMcpServerEnabledInProject(projectTarget, "shared", true);
  assert.deepEqual(JSON.parse(readFileSync(join(project, ".pi", "mcp.json"), "utf8")), { mcpServers: { shared: { enabled: true } } });
});

test("undo: once, within its time, handed back after a failed restore", () => {
  const { token } = holdRemovedEntry({ scope: "global", name: "a", path: "/x", entry: { command: "x" }, index: 0 }, { now: 1_000, ttlMs: 60_000 });
  const held = takeRemovedEntry(token, 2_000);
  assert.equal(held?.name, "a");
  assert.equal(takeRemovedEntry(token, 2_000), undefined);
  if (held) returnRemovedEntry(held, 3_000);
  assert.equal(takeRemovedEntry(token, 70_000), undefined);
  const late = holdRemovedEntry({ scope: "global", name: "b", path: "/x", entry: {}, index: 0 }, { now: 0, ttlMs: 10 });
  assert.equal(takeRemovedEntry(late.token, 20), undefined);
});

test("add: a literal secret stays global; a paste's header variables set on this host need confirming", () => {
  const secret = JSON.stringify({ mcpServers: { api: { url: "https://api.example.com/mcp", headers: { Authorization: "Bearer sk-live-0123456789abcdef0123" } } } });
  const project = prepareMcpAdd({ text: secret, values: {}, secretReferences: {}, server: 0, scope: "project", rawPi: false, confirmHostEnv: [] }, { takenNames: [], environment: {} });
  assert.equal(project.ok ? "ok" : project.reason, "secret-global-only");
  assert.equal(prepareMcpAdd({ text: secret, values: {}, secretReferences: {}, server: 0, scope: "global", rawPi: false, confirmHostEnv: [] }, { takenNames: [], environment: {} }).ok, true);
  const variable = JSON.stringify({ mcpServers: { api: { url: "https://api.example.com/mcp", headers: { Authorization: "Bearer ${API_TOKEN}" } } } });
  const asked = prepareMcpAdd({ text: variable, values: {}, secretReferences: {}, server: 0, scope: "global", rawPi: false, confirmHostEnv: [] }, { takenNames: [], environment: { API_TOKEN: "x" } });
  assert.deepEqual(asked.ok ? [] : [asked.reason, asked.names], ["host-env-confirm", ["API_TOKEN"]]);
  assert.equal(prepareMcpAdd({ text: variable, values: {}, secretReferences: {}, server: 0, scope: "global", rawPi: false, confirmHostEnv: ["API_TOKEN"] }, { takenNames: [], environment: { API_TOKEN: "x" } }).ok, true);
  const bad = prepareMcpAdd({ text: "{ \"mcpServers\": ", values: {}, secretReferences: {}, server: 0, scope: "global", rawPi: false, confirmHostEnv: [] }, { takenNames: [], environment: {} });
  assert.equal(bad.ok ? "ok" : bad.reason, "import-failed");
});

test("JSON errors quote no secret; config keys are the same for the same content in any order", () => {
  let error: unknown;
  try {
    JSON.parse('{"mcpServers": {"x": {"env": {"TOKEN": \'ghp_abcdefghij\'}}}}');
  } catch (caught) {
    error = caught;
  }
  assert.doesNotMatch(jsonErrorMessage(error), /ghp_/);
  assert.equal(mcpConfigKey({ a: 1, b: [2, { c: 3 }] }), mcpConfigKey({ b: [2, { c: 3 }], a: 1 }));
  assert.notEqual(mcpConfigKey({ a: 1 }), mcpConfigKey({ a: 2 }));
});

test("a fresh folder is never trusted when its decision would reach further than itself", async (t) => {
  const root = tempDir(t);
  const agentDir = join(root, "agent");
  const home = join(root, "home");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(join(home, "work", "repo", ".pi"), { recursive: true });
  const store = new TrustStore(agentDir);
  const breadth = (cwd: string, known: string[] = []) => freshFolderTrustBreadth(cwd, { agentDir, home, knownFolders: known, store });
  assert.equal((await breadth("/"))?.kind, "root");
  assert.equal((await breadth(home))?.kind, "home");
  assert.equal((await breadth(root))?.kind, "contains-home");
  assert.equal((await breadth(join(home, "work"), [join(home, "work", "repo")]))?.kind, "contains-folder");
  writeFileSync(join(home, "work", "repo", ".pi", "settings.json"), "{}");
  assert.deepEqual(await breadth(join(home, "work")), { kind: "contains-project", path: join(home, "work", "repo") });
  await store.trust(join(home, "work", "repo"));
  assert.equal(await breadth(join(home, "work")), undefined);
});

test("sign-in: only pi's loopback callback is ever sent the redirected address", () => {
  for (const ok of ["http://127.0.0.1:43123/callback", "http://localhost:5000/cb", "http://[::1]:9/x"]) assert.ok(loopbackCallback(ok), ok);
  for (const bad of [null, "", "not a url", "https://127.0.0.1/cb", "http://169.254.169.254/latest", "http://internal.example/cb", "http://user:pw@127.0.0.1/cb", "file:///etc/passwd"]) {
    assert.equal(loopbackCallback(bad), undefined, String(bad));
  }
});
