// Settings › MCP against the real system pi: add from a paste, the overview,
// Test (pi connects the one entry), the switches, exposure, remove and undo,
// a project's servers only once a decision trusts it, an override in the
// project, sign-out of a server that does not use OAuth. The server is a
// small stdio MCP server (testing/echo-server.mjs); no network.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ChosenFolders } from "@pi2web/files";
import { realPiTestApp, skipWithoutPi as skip, systemPi } from "@pi2web/server/testing";
import { createSettingsModule } from "./index.ts";
import { startOAuthMcpServer } from "./mcp-oauth-server.test-support.ts";

const ECHO = fileURLToPath(new URL("./mcp-echo-server.test-support.ts", import.meta.url));
const paste = (name: string, extra: Record<string, unknown> = {}) => JSON.stringify({ mcpServers: { [name]: { command: "node", args: [ECHO], ...extra } } });

async function setup(t: { after(fn: () => unknown): void }) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-mcp-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const agentDir = join(home, "agent");
  mkdirSync(agentDir, { recursive: true });
  const project = join(home, "project");
  mkdirSync(join(project, ".pi"), { recursive: true });
  writeFileSync(join(project, ".pi", "settings.json"), "{}\n");
  await ChosenFolders.at(join(home, ".p2w-state")).add(project);
  const { call, processes } = realPiTestApp(t, [createSettingsModule()], home, agentDir);
  const json = async (res: Response | Promise<Response>) => {
    const r = await res;
    return { status: r.status, body: (await r.json()) as any };
  };
  const post = (body: Record<string, unknown>) => json(call("/api/mcp", { cwd: project, ...body }));
  return { home, agentDir, project, call, json, post, processes };
}

test("real pi: add from a paste, list, test, switch, exposure, remove and undo", { skip, timeout: 120_000 }, async (t) => {
  const { agentDir, project, json, call, post } = await setup(t);
  const added = await post({ action: "add", text: paste("echo"), scope: "global" });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.deepEqual(added.body.added, { scope: "global", name: "echo", path: join(agentDir, "mcp.json") });
  const [echo] = added.body.servers;
  assert.deepEqual([echo.name, echo.transport, echo.command, echo.enabled, echo.exposure, echo.validated], ["echo", "stdio", "node", true, "codemode", true]);
  assert.equal(added.body.mcp.available, true);

  const tested = await json(call("/api/mcp/test", { scope: "global", name: "echo", cwd: project }));
  assert.equal(tested.status, 200, JSON.stringify(tested.body));
  assert.equal(tested.body.result.state, "connected");
  // pi's connection keeps each tool's description and read-only hint (T6.5/3).
  assert.deepEqual(tested.body.result.tools, [{ name: "echo", description: "Echo the text", readOnly: true, exposure: "codemode" }]);
  assert.equal(tested.body.result.cwd, project);
  // The status belongs to the entry as the file holds it.
  const listed = await json(call(`/api/mcp?cwd=${encodeURIComponent(project)}`));
  assert.equal(listed.body.servers[0].status.state, "connected");

  const off = await post({ action: "disable", scope: "global", name: "echo" });
  assert.equal(off.body.servers[0].enabled, false);
  assert.equal(JSON.parse(readFileSync(join(agentDir, "mcp.json"), "utf8")).mcpServers.echo.enabled, false);
  const on = await post({ action: "enable", scope: "global", name: "echo" });
  assert.equal(on.body.servers[0].enabled, true);
  assert.equal("enabled" in JSON.parse(readFileSync(join(agentDir, "mcp.json"), "utf8")).mcpServers.echo, false);
  const direct = await post({ action: "set-exposure", scope: "global", name: "echo", exposure: "direct" });
  assert.equal(direct.body.servers[0].exposure, "direct");

  const removed = await post({ action: "remove", scope: "global", name: "echo" });
  assert.deepEqual(removed.body.servers, []);
  const restored = await post({ action: "undo", token: removed.body.undo.token });
  assert.deepEqual(restored.body.restored, { scope: "global", name: "echo" });
  assert.equal(restored.body.servers[0].exposure, "direct");
  assert.equal((await post({ action: "undo", token: removed.body.undo.token })).status, 410);

  // A name taken gets a free one to suggest; P2W_PASSWORD is never added.
  const taken = await post({ action: "add", text: paste("echo"), scope: "global" });
  assert.deepEqual([taken.status, taken.body.reason, taken.body.suggestedName], [409, "name-taken", "echo-2"]);
  const password = await post({ action: "add", text: paste("leak", { env: { KEY: "${P2W_PASSWORD}" } }), scope: "global" });
  assert.equal(password.body.reason, "web-password");
  // Not an OAuth server: nothing to sign out of.
  assert.equal((await post({ action: "sign-out", scope: "global", name: "echo" })).body.reason, "sign-in-not-oauth");
});

test("real pi: a failing server's error comes back masked; pi's validator and the listing agree", { skip, timeout: 120_000 }, async (t) => {
  const { agentDir, project, json, call } = await setup(t);
  writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({
    mcpServers: {
      bad: { command: "node", args: [ECHO], env: { MCP_ECHO_FAIL: "s3cr3t-value" } },
      ftp: { url: "ftp://example.com/mcp" },
      sse: { type: "sse", url: "https://example.com/sse" },
      "a-b": { command: "node" },
      a_b: { command: "node" },
    },
  }));
  const failed = await json(call("/api/mcp/test", { scope: "global", name: "bad", cwd: project }));
  assert.equal(failed.body.result.state, "failed");
  assert.match(failed.body.result.stderr, /token •••/);
  assert.doesNotMatch(JSON.stringify(failed.body), /s3cr3t-value/);
  const listed = await json(call("/api/mcp"));
  const errors = Object.fromEntries(listed.body.servers.map((s: any) => [s.name, s.invalidError ?? null]));
  assert.deepEqual(errors, {
    bad: null,
    ftp: 'server "ftp": url must be an http or https URL',
    sse: 'server "sse": legacy SSE transport is not supported; use the streamable HTTP URL',
    "a-b": null,
    a_b: 'server "a_b" conflicts with "a-b"',
  });
  assert.equal((await json(call("/api/mcp/test", { scope: "global", name: "ftp" }))).body.reason, "server-invalid");
});

test("real pi: project servers only in a folder a decision trusts; an override switches a global server there", { skip, timeout: 120_000 }, async (t) => {
  const { agentDir, project, json, call, post } = await setup(t);
  writeFileSync(join(agentDir, "mcp.json"), paste("shared"));
  writeFileSync(join(project, ".pi", "mcp.json"), paste("local"));
  const untrusted = await json(call(`/api/mcp?cwd=${encodeURIComponent(project)}`));
  assert.deepEqual(untrusted.body.servers.map((s: any) => [s.scope, s.name]), [["global", "shared"], ["project", "local"]]);
  assert.equal(untrusted.body.project.trust.trusted, false);
  assert.equal((await json(call("/api/mcp/test", { scope: "project", name: "local", cwd: project }))).body.reason, "project-untrusted");
  assert.equal((await post({ action: "disable", scope: "project", name: "local" })).body.reason, "project-untrusted");

  writeFileSync(join(agentDir, "trust.json"), JSON.stringify({ [project]: true }));
  const tested = await json(call("/api/mcp/test", { scope: "project", name: "local", cwd: project }));
  assert.equal(tested.body.result.state, "connected");
  const inProject = await post({ action: "set-in-project", name: "shared", enabled: false });
  assert.equal(inProject.status, 200, JSON.stringify(inProject.body));
  assert.deepEqual(JSON.parse(readFileSync(join(project, ".pi", "mcp.json"), "utf8")).mcpServers.shared, { enabled: false });
  const override = inProject.body.servers.find((s: any) => s.scope === "project" && s.name === "shared");
  assert.deepEqual([override.override, override.enabled, override.command], [{ keys: ["enabled"] }, false, "node"]);
  assert.equal(inProject.body.servers.find((s: any) => s.scope === "global").overriddenByProject, true);
});

test("real pi: the built-ins' switches as pi's resolver reads the extensions settings, a trusted project's on top", { skip, timeout: 120_000 }, async (t) => {
  const { agentDir, project, call, json } = await setup(t);
  const overview = async () => (await json(call(`/api/mcp?cwd=${encodeURIComponent(project)}`))).body;
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ extensions: ["!builtin:*", "+builtin:codemode"] }));
  const off = await overview();
  assert.deepEqual(off.mcp, { available: false, reason: "builtin-disabled", error: "the extensions setting turns builtin:mcp off", settingsPath: join(agentDir, "settings.json") });
  assert.deepEqual(off.toolSearchDisabled, { settingsPath: join(agentDir, "settings.json") });
  assert.equal(off.codemode.builtinDisabled, false);
  // The project's own list wins once pi trusts the folder; the global switch is still named.
  writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ extensions: ["+builtin:mcp"] }));
  assert.equal((await overview()).mcp.available, false, "an untrusted project's settings are not read");
  writeFileSync(join(agentDir, "trust.json"), JSON.stringify({ [project]: true }));
  const trusted = await overview();
  assert.deepEqual(trusted.mcp, { available: true });
  assert.ok(trusted.toolSearchDisabled);
});

test("real pi: an open session whose /mcp comes from another extension is named (hostInactive)", { skip, timeout: 120_000 }, async (t) => {
  const { agentDir, project, call, json, processes } = await setup(t);
  const overview = async () => (await json(call(`/api/mcp?cwd=${encodeURIComponent(project)}`))).body;
  const session = await processes.open({ cwd: project });
  assert.equal((await overview()).hostInactive, undefined, "pi's own /mcp");
  await processes.close(session.sessionId);

  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  const extension = join(agentDir, "extensions", "other-mcp.ts");
  writeFileSync(extension, "export default function (pi) { pi.registerCommand(\"mcp\", { description: \"Other MCP\", handler: async () => {} }); }\n");
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ extensions: ["-builtin:mcp"] }));
  await processes.open({ cwd: project });
  const inactive = (await overview()).hostInactive;
  assert.deepEqual([inactive?.owner, inactive?.cwd], [extension, project], JSON.stringify(inactive));
});

test("real pi: sign in through a pasted redirect address, then sign out", { skip, timeout: 120_000 }, async (t) => {
  const { agentDir, project, json, call, post } = await setup(t);
  const server = await startOAuthMcpServer();
  t.after(() => server.close());
  writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { docs: { url: server.url } } }));
  const listed = await json(call("/api/mcp"));
  assert.deepEqual([listed.body.servers[0].usesOAuth, listed.body.servers[0].signedIn], [true, false]);

  const started = await json(call("/api/mcp/sign-in", { scope: "global", name: "docs", cwd: project }));
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const poll = async (until: (flow: any) => boolean) => {
    for (let i = 0; i < 200; i++) {
      const flow = (await json(call(`/api/mcp/sign-in/${started.body.flowId}`))).body;
      if (until(flow)) return flow;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("the sign-in did not get there");
  };
  const waiting = await poll((flow) => flow.phase === "authorize");
  const authorization = new URL(waiting.authorizationUrl);
  const redirect = new URL(authorization.searchParams.get("redirect_uri") as string);
  const pasted = (params: Record<string, string>) => json(call(`/api/mcp/sign-in/${started.body.flowId}`, { redirectUrl: `${redirect.href}?${new URLSearchParams(params)}` }));
  assert.equal((await pasted({ code: "x", state: "someone-else" })).body.reason, "redirect-state-mismatch");
  assert.equal((await pasted({ state: authorization.searchParams.get("state") as string })).body.reason, "redirect-no-code");
  assert.equal((await pasted({ code: "abc", state: authorization.searchParams.get("state") as string })).status, 200);
  const done = await poll((flow) => ["done", "failed", "expired"].includes(flow.phase));
  assert.equal(done.phase, "done", JSON.stringify(done));
  assert.equal(done.result.state, "connected");
  assert.deepEqual(done.result.tools.map((tool: any) => tool.name), ["search"]);
  assert.match(readFileSync(join(agentDir, "mcp-auth.json"), "utf8"), /good-token/);
  assert.equal((await json(call("/api/mcp"))).body.servers[0].signedIn, true);

  const signedOut = await post({ action: "sign-out", scope: "global", name: "docs" });
  assert.deepEqual(signedOut.body.signedOut, { scope: "global", name: "docs", removed: true });
  assert.equal(signedOut.body.servers[0].signedIn, false);
});

test("pi's own loader refuses exactly the entries the listing refuses", { skip, timeout: 60_000 }, async (t) => {
  const { home, agentDir, json, call } = await setup(t);
  const entries: Record<string, unknown> = {
    ok: { command: "node", enabled: false },
    url: { url: "https://example.com/mcp", enabled: false, exposure: "codemode-deferred" },
    noKind: { enabled: false },
    badArgs: { command: "node", args: [1], enabled: false },
    badEnv: { command: "node", env: { A: 1 }, enabled: false },
    badTimeout: { command: "node", timeout: 0, enabled: false },
    badExposure: { command: "node", exposure: "loud", enabled: false },
    badTool: { command: "node", toolExposure: { x: "loud" }, enabled: false },
    badHeaders: { url: "https://example.com", headers: { A: 1 }, enabled: false },
    badOauth: { url: "https://example.com", oauth: { callbackPort: 0 }, enabled: false },
    badCallback: { url: "https://example.com", oauth: { callbackUrl: "https://example.com/cb" }, enabled: false },
    cimd: { url: "https://example.com", oauth: { clientRegistration: "cimd", clientId: "x" }, enabled: false },
    metadata: { url: "https://example.com", oauth: { authServerMetadataUrl: "http://example.com/m" }, enabled: false },
    auth: { url: "http://example.com", auth: { provider: "x" }, enabled: false },
    "bad name": { command: "node", enabled: false },
    sse: { type: "sse", url: "https://example.com", enabled: false },
  };
  writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: entries }));
  const run = spawnSync(systemPi as string, ["mcp", "list", "--json"], { cwd: home, env: { ...process.env, PI_CODING_AGENT_DIR: agentDir }, encoding: "utf8" });
  const piErrors = (JSON.parse(run.stdout) as { errors: string[] }).errors.map((e) => e.replace(`${join(agentDir, "mcp.json")}: `, "")).sort();
  const ours = (await json(call("/api/mcp"))).body.servers.flatMap((s: any) => (s.invalidError ? [s.invalidError] : [])).sort();
  assert.deepEqual(ours, piErrors);
  assert.ok(ours.length >= 14);
});
