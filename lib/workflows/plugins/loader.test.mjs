import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// 13 §2 "Plugins (11)": the example plugin loads; namespace collision, wrong apiVersion, a module
// that throws while loading, a missing type becomes a placeholder, a reload activates triggers again.
const jiti = createJiti(import.meta.url, { interopDefault: true });
const EXAMPLE = fileURLToPath(new URL("../../../packages/workflow-sdk/examples/hello-plugin/", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "pi-web-workflow-plugins-"));
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
test.after(() => rmSync(root, { recursive: true, force: true }));
const { loadWorkflowPlugin } = await jiti.import("./loader.ts");
const { createBuiltinRegistry } = await jiti.import("../nodes/index.ts");
const { createWorkflowService } = await jiti.import("../service.ts");

/** A copy of the example plugin with its manifest changed. */
function variant(name, change = (manifest) => manifest, files = {}) {
  const dir = join(root, name);
  cpSync(EXAMPLE, dir, { recursive: true });
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  pkg.name = name;
  pkg.pi.workflow = change(pkg.pi.workflow);
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
  return dir;
}

test("the example plugin registers its namespaced types", async () => {
  const registry = createBuiltinRegistry();
  const plugin = await loadWorkflowPlugin(EXAMPLE, registry);
  assert.deepEqual(plugin.errors, []);
  assert.deepEqual(plugin.nodeTypes.sort(), ["hello.greet", "hello.ticker"]);
  assert.deepEqual(plugin.credentialTypes, ["hello.helloApi"]);
  assert.equal(registry.get("hello.greet").source, "plugin");
  assert.equal(registry.describe().find((type) => type.type === "hello.ticker").isTrigger, true);
});

test("broken plugins load nothing and say why; the others still load", async () => {
  const registry = createBuiltinRegistry();
  const wrongVersion = await loadWorkflowPlugin(variant("wrong-version", (manifest) => ({ ...manifest, apiVersion: 2 })), registry);
  assert.match(wrongVersion.errors[0], /unsupported_api_version: 2/);
  const reserved = await loadWorkflowPlugin(variant("reserved", (manifest) => ({ ...manifest, namespace: "core" })), registry);
  assert.match(reserved.errors[0], /reserved/);
  const throwing = await loadWorkflowPlugin(variant("throwing", (manifest) => manifest, { "nodes/greet.node.js": "throw new Error('broken at load');\nexport default {};" }), registry);
  assert.match(throwing.errors.join(" "), /broken at load/);
  assert.equal(registry.has("hello.ticker"), false, "a broken plugin registers none of its types");
  const escaping = await loadWorkflowPlugin(variant("escaping", (manifest) => ({ ...manifest, nodes: ["../../etc/passwd"] })), registry);
  assert.match(escaping.errors[0], /outside the package/);
  const good = await loadWorkflowPlugin(variant("good"), registry);
  assert.deepEqual(good.errors, []);
  const collision = await loadWorkflowPlugin(variant("collision"), registry);
  assert.match(collision.errors[0], /already used by good/);
});

test("a missing type becomes a placeholder; a reload activates the plugin's triggers again", async () => {
  const service = createWorkflowService({ agentDir: join(root, "agent"), assertCwdAllowed: async () => {} });
  await service.started;
  await service.reloadPlugins([EXAMPLE]);
  const workflow = service.store.create({
    name: "plugin user",
    nodes: [
      { id: "t", name: "Tick", type: "hello.ticker", typeVersion: 1, position: [0, 0], parameters: { label: "go" } },
      { id: "g", name: "Greet", type: "hello.greet", typeVersion: 1, position: [200, 0], parameters: { name: "={{ $json.label }}" } },
    ],
    connections: { Tick: { main: [[{ node: "Greet", type: "main", index: 0 }]] } },
  });
  assert.deepEqual(service.validate(workflow).filter((issue) => issue.severity === "error"), []);
  // A manual run through the plugin's nodes.
  const run = service.run({ workflow, mode: "manual", triggerNode: "Tick" });
  const [summary, result] = await Promise.all([run.done, run.result]);
  assert.equal(summary.status, "success", summary.errorMessage);
  assert.equal(result.runData.Greet[0].data.main[0][0].json.message, "Hello, go!");
  // Activate: the trigger runs once; a reload activates it again with the new modules.
  globalThis.__helloTickerActivations = 0;
  service.store.setActive(workflow.id, true);
  await service.triggers.onSaved(service.store.get(workflow.id));
  assert.equal(globalThis.__helloTickerActivations, 1);
  await service.reloadPlugins([EXAMPLE]);
  assert.equal(globalThis.__helloTickerActivations, 2);
  // Removed: the nodes stay as placeholders, the workflow cannot be activated or run.
  await service.reloadPlugins([]);
  const issues = service.validate(service.store.get(workflow.id));
  assert.ok(issues.some((issue) => issue.code === "unknown_node_type" && issue.nodeName === "Greet"));
  assert.ok(service.triggers.activation(workflow.id).error, "the activation failed");
  assert.equal(service.store.get(workflow.id).nodes[1].parameters.name, "={{ $json.label }}", "parameters are kept");
  await service.close();
});
