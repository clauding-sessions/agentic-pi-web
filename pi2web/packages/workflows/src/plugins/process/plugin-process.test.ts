/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read run data by path */
// T9.5/3 (W4): workflow plugins run in a process of their own. Their node runs
// there with the server's parameters, expressions, static data and waits; a
// crash or an endless loop ends that process, not the server, and it starts
// again with the plugins loaded anew.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ExecuteContext } from "../../node-types.ts";
import { createBuiltinRegistry } from "../../nodes/index.ts";
import { nodePorts, resolveOutputNames } from "../../registry.ts";
import { createWorkflowService } from "../../service.ts";
import type { Params, WorkflowFile } from "../../types.ts";
import { PluginProcess } from "./plugin-process.ts";

const PROBE = fileURLToPath(new URL("../fixtures/process-plugin/", import.meta.url));
const HELLO = fileURLToPath(new URL("../fixtures/hello-plugin/", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "p2w-plugin-process-"));
after(() => rmSync(root, { recursive: true, force: true }));
// One of Pi2Web's own variables: the plugin process does not see it (S13).
process.env.P2W_PROBE_SECRET = "server only";

async function until<T>(read: () => T | undefined | Promise<T | undefined>, what: string, ms = 20_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 50))) {
    const value = await read();
    if (value) return value;
  }
  throw new Error(`timed out waiting for ${what}`);
}

function probeWorkflow(service: ReturnType<typeof createWorkflowService>, parameters: Params): WorkflowFile {
  return service.store.create({
    name: `probe ${JSON.stringify(parameters)}`,
    nodes: [
      { id: "s", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "p", name: "Probe", type: "probe.probe", typeVersion: 1, position: [200, 0], parameters },
      { id: "q", name: "Probe 2", type: "probe.probe", typeVersion: 1, position: [400, 0], parameters: {} },
    ],
    connections: { Start: { main: [[{ node: "Probe", type: "main", index: 0 }]] }, Probe: { main: [[{ node: "Probe 2", type: "main", index: 0 }]] } },
  });
}

async function runProbe(service: ReturnType<typeof createWorkflowService>, parameters: Params, workflow = probeWorkflow(service, parameters)) {
  const run = service.run({ workflow, mode: "manual", triggerNode: "Start" });
  const [summary, result] = await Promise.all([run.done, run.result]);
  return { summary, result: result as any, workflow };
}

test("a plugin node runs in the plugin process with the server's parameters, expressions, static data and hints", async () => {
  const service = createWorkflowService({ agentDir: join(root, "run"), host: { assertCwdAllowed: async () => {} } });
  await service.started;
  const [plugin] = await service.reloadPlugins([PROBE]);
  assert.deepEqual(plugin?.errors, []);
  assert.deepEqual(plugin?.nodeTypes, ["probe.probe"]);

  // Ports and labels a function computes: asked for synchronously.
  const registered = service.registry.get("probe.probe");
  assert.ok(registered);
  assert.equal(nodePorts(registered.definition, { parameters: { branches: 3 } }).outputs.length, 3);
  assert.deepEqual(resolveOutputNames(registered.definition, { branches: 2 }), ["branch 1", "branch 2"]);

  const workflow = probeWorkflow(service, { text: "={{ 'hi ' + $json.x }}", branches: 2 });
  const first = await runProbe(service, {}, workflow);
  assert.equal(first.summary.status, "success", first.summary.errorMessage);
  const [item] = first.result.runData.Probe[0].data.main[0];
  assert.equal(item.json.text, "hi undefined");
  assert.equal(item.json.sum, 2);
  assert.notEqual(item.json.pid, process.pid, "the node ran in another process");
  assert.equal(item.json.secret, null);
  assert.equal(first.result.runData.Probe[0].data.main.length, 2);
  assert.deepEqual(first.result.runData.Probe[0].hints?.map((hint: any) => hint.message), ["probed"]);
  // Static data the plugin changed is the server's: the next node sees it.
  assert.equal(first.result.runData["Probe 2"][0].data.main[0][0].json.runs, 2);

  // A plugin's error arrives as it was thrown; a wait ends the run as waiting.
  const failed = await runProbe(service, { mode: "fail" });
  assert.equal(failed.summary.status, "error");
  assert.equal(failed.result.runData.Probe[0].error.message, "probe failed");
  const waiting = await runProbe(service, { mode: "wait" });
  assert.equal(waiting.summary.status, "waiting");

  // Credential functions run there too.
  const credential = service.registry.credentialModule("probe.probeApi");
  const authenticated = await credential?.authenticate?.({ token: "t" }, { url: "https://example.invalid" });
  assert.match(String(authenticated?.headers?.["x-probe"]), /^t@\d+$/);
  assert.notEqual(authenticated?.headers?.["x-probe"], `t@${process.pid}`);
  assert.equal(typeof credential?.test, "function");
  await service.close();
});

test("a crash fails the node, not the server; the plugin process starts again with the plugins", async () => {
  const service = createWorkflowService({ agentDir: join(root, "crash"), host: { assertCwdAllowed: async () => {} } });
  await service.started;
  await service.reloadPlugins([PROBE]);
  const before = await runProbe(service, {});
  const crashed = await runProbe(service, { mode: "crash" });
  assert.equal(crashed.summary.status, "error");
  assert.match(String(crashed.summary.errorMessage), /plugin process stopped/);
  // Started again and loaded anew: the same node runs, in a new process.
  const after = await until(async () => {
    const attempt = await runProbe(service, {});
    return attempt.summary.status === "success" ? attempt : undefined;
  }, "the plugin process to start again");
  assert.notEqual(after.result.runData.Probe[0].data.main[0][0].json.pid, before.result.runData.Probe[0].data.main[0][0].json.pid);
  await service.close();
});

test("after a crash the active workflows with plugin triggers are activated again", async () => {
  const service = createWorkflowService({ agentDir: join(root, "triggers"), host: { assertCwdAllowed: async () => {} } });
  await service.started;
  await service.reloadPlugins([PROBE, HELLO]);
  const workflow = service.store.create({
    name: "ticking",
    nodes: [{ id: "t", name: "Tick", type: "hello.ticker", typeVersion: 1, position: [0, 0], parameters: {} }],
    connections: {},
  });
  const triggered = (count: number) =>
    until(() => (service.executions.list({ workflowId: workflow.id, mode: ["trigger"] }).items.length >= count ? true : undefined), `${count} triggered runs`);
  service.store.setActive(workflow.id, true);
  const saved = service.store.get(workflow.id);
  assert.ok(saved);
  await service.triggers.onSaved(saved);
  await triggered(1);
  // The ticker emits once per activation: a second run means the restart activated it again.
  const { result } = await runProbe(service, {});
  process.kill(result.runData.Probe[0].data.main[0][0].json.pid, "SIGKILL");
  await triggered(2);
  await service.close();
});

test("an endless loop is ended: a synchronous call times out, the watchdog ends a stuck run", async (t) => {
  const plugins = new PluginProcess({ syncTimeoutMs: 300, pingIntervalMs: 100, pingTimeoutMs: 500, log: () => {} });
  t.after(() => plugins.close());
  const registry = createBuiltinRegistry();
  await plugins.load([PROBE], registry);
  const definition = registry.get("probe.probe")?.definition;
  assert.ok(definition);
  const pid = plugins.pid;
  // Ports: the call gives up after its time limit, the ports are none, the process is ended.
  const started = Date.now();
  assert.deepEqual(nodePorts(definition, { parameters: { mode: "loopPorts" } }).outputs, []);
  assert.ok(Date.now() - started < 2_000);
  await until(() => (plugins.restarts === 1 && plugins.pid !== undefined && plugins.pid !== pid ? true : undefined), "the restart");
  assert.equal(plugins.restarts, 1);
});

test("the watchdog ends a plugin process stuck in a run; the run fails, the server goes on", async (t) => {
  const plugins = new PluginProcess({ pingIntervalMs: 100, pingTimeoutMs: 500, log: () => {} });
  t.after(() => plugins.close());
  const registry = createBuiltinRegistry();
  await plugins.load([PROBE], registry);
  const execute = registry.get("probe.probe")?.definition.execute;
  assert.ok(execute);
  const ctx = {
    node: { id: "p", name: "Probe", type: "probe.probe", typeVersion: 1, position: [0, 0], parameters: { mode: "loop" } },
    workflow: { id: "w", name: "w", active: false, timezone: "UTC" },
    execution: { id: "e", mode: "manual", customData: {} },
    runIndex: 0,
    signal: new AbortController().signal,
    getInputData: () => [{ json: {} }],
    getInputCount: () => 1,
    getResumeData: () => undefined,
    getNodeParameter: (name: string) => (name === "mode" ? "loop" : undefined),
  } as unknown as ExecuteContext;
  const started = Date.now();
  await assert.rejects(execute(ctx), /plugin process stopped/);
  assert.ok(Date.now() - started < 5_000);
  await until(() => (plugins.restarts === 1 ? true : undefined), "the restart");
});
