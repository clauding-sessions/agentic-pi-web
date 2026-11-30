import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { ExpressionSandbox } = await jiti.import("./sandbox.ts");
const { splitTemplate, rewriteExtensions, expressionSyntaxError } = await jiti.import("./parse.ts");

const statics = {
  timezone: "Europe/Berlin",
  workflow: { id: "wf1", name: "Demo", active: false },
  execution: { id: "ex1", mode: "manual" },
  vars: { region: "eu" },
  env: {},
};

function source(overrides = {}) {
  const custom = {};
  const items = [{ json: { name: "Ada", n: 5, list: [3, 1, 2], nested: { a: { b: 1 } } } }];
  return {
    currentItem: () => items[0],
    inputItems: () => items,
    nodeItems: (node) => (node === "Start" ? [{ json: { started: true } }] : undefined),
    pairedItem: (node) => {
      if (node === "Start") return { json: { started: true } };
      throw Object.assign(new Error(`Referenced node "${node}" does not exist`), { code: "node_not_found" });
    },
    isExecuted: (node) => node === "Start",
    params: () => ({ mode: "manual" }),
    nodeContext: () => ({}),
    prevNode: () => ({ name: "Start", outputIndex: 0, runIndex: 0 }),
    agent: () => ({ text: "hi", sessionId: "s1" }),
    customDataGet: (key) => (key ? custom[key] : { ...custom }),
    customDataSet: (key, value) => { custom[key] = value; },
    ...overrides,
  };
}

const info = { itemIndex: 0, runIndex: 0, nodeVersion: 1 };

test("keeps the type of a single expression and joins templates as text", () => {
  const sandbox = new ExpressionSandbox(statics);
  assert.equal(sandbox.evaluate("={{ $json.n + 1 }}", source(), info), 6);
  assert.deepEqual(sandbox.evaluate("={{ $json.nested }}", source(), info), { a: { b: 1 } });
  assert.equal(sandbox.evaluate("=Hello {{ $json.name }}, {{ $json.nested }}!", source(), info), 'Hello Ada, {"a":{"b":1}}!');
  assert.equal(sandbox.evaluate("=x{{ $json.missing }}y", source(), info), "xy");
  assert.equal(sandbox.evaluate("={{ { a: { b: 2 } }.a.b }}", source(), info), 2);
  assert.equal(sandbox.evaluate("=\\{{ literal }}", source(), info), "{{ literal }}");
  assert.equal(sandbox.evaluate("={{ (() => { const a = 1; return a + 1 })() }}", source(), info), 2);
});

test("context variables", () => {
  const sandbox = new ExpressionSandbox(statics);
  const s = source();
  assert.equal(sandbox.evaluate("={{ $('Start').item.json.started }}", s, info), true);
  assert.equal(sandbox.evaluate("={{ $node['Start'].json.started }}", s, info), true);
  assert.equal(sandbox.evaluate("={{ $input.first().json.name }}", s, info), "Ada");
  assert.equal(sandbox.evaluate("={{ $input.all().length }}", s, info), 1);
  assert.equal(sandbox.evaluate("={{ $workflow.name }}", s, info), "Demo");
  assert.equal(sandbox.evaluate("={{ $execution.id }}", s, info), "ex1");
  assert.equal(sandbox.evaluate("={{ $vars.region }}", s, info), "eu");
  assert.equal(sandbox.evaluate("={{ $prevNode.name }}", s, info), "Start");
  assert.equal(sandbox.evaluate("={{ $itemIndex }}-{{ $runIndex }}", s, { ...info, itemIndex: 3, runIndex: 2 }), "3-2");
  assert.equal(sandbox.evaluate("={{ $agent.text }}", s, info), "hi");
  assert.equal(sandbox.evaluate("={{ $if($json.n > 3, 'big', 'small') }}", s, info), "big");
  assert.equal(sandbox.evaluate("={{ $ifEmpty($json.missing, 'fb') }}", s, info), "fb");
  assert.deepEqual(sandbox.evaluate("={{ $jmespath({ people: [{ n: 'a', age: 3 }, { n: 'b', age: 9 }] }, 'people[?age > `5`].n') }}", s, info), ["b"]);
  assert.equal(sandbox.evaluate("={{ $jmespath($json, 'name') }}", s, info), "Ada");
  assert.throws(() => sandbox.evaluate("={{ $jmespath($json, '[[') }}", s, info), (error) => error.code === "expression_error");
  sandbox.evaluate("={{ $execution.customData.set('k', 'v') }}", s, info);
  assert.equal(sandbox.evaluate("={{ $execution.customData.get('k') }}", s, info), "v");
  assert.throws(() => sandbox.evaluate("={{ $('Nope').item }}", s, info), (error) => error.code === "node_not_found");
});

test("luxon DateTime in the workflow time zone", () => {
  const sandbox = new ExpressionSandbox(statics);
  assert.equal(sandbox.evaluate("={{ $now.zoneName }}", source(), info), "Europe/Berlin");
  assert.match(sandbox.evaluate("={{ $today }}", source(), info), /T00:00:00\.000\+0[12]:00$/);
  assert.equal(sandbox.evaluate("={{ DateTime.fromISO('2026-01-02').plus({ days: 1 }).toISODate() }}", source(), info), "2026-01-03");
  assert.equal(sandbox.evaluate("={{ '2026-03-04'.toDateTime().year }}", source(), info), 2026);
});

test("extension methods without touching prototypes", () => {
  const sandbox = new ExpressionSandbox(statics);
  const s = source();
  assert.equal(sandbox.evaluate("={{ $json.list.sum() }}", s, info), 6);
  assert.deepEqual(sandbox.evaluate("={{ [1, null, 2, ''].compact().sum() }}", s, info), 3);
  assert.equal(sandbox.evaluate("={{ 'Hello World'.toSnakeCase() }}", s, info), "hello_world");
  assert.equal(sandbox.evaluate("={{ ''.isEmpty() }}", s, info), true);
  assert.equal(sandbox.evaluate("={{ 'a@b.de'.extractDomain() }}", s, info), "b.de");
  assert.equal(sandbox.evaluate("={{ 'abc'.hash('sha256').length }}", s, info), 64);
  assert.equal(sandbox.evaluate("={{ 'hi'.base64Encode().base64Decode() }}", s, info), "hi");
  assert.equal(sandbox.evaluate("={{ (1.256).round(2) }}", s, info), 1.26);
  assert.equal(sandbox.evaluate("={{ $json.nested.keys().join(',') }}", s, info), "a");
  assert.equal(sandbox.evaluate("={{ [3,1].first() }}", s, info), 3);
  assert.equal(typeof "".isEmpty, "undefined");
  assert.equal(rewriteExtensions("$json.list.sum()"), '__ext($json.list, "sum")()');
  assert.equal(rewriteExtensions("a.compact().sum(b.first())"), '__ext(__ext(a, "compact")(), "sum")(__ext(b, "first")())');
});

test("escape attempts fail", () => {
  const sandbox = new ExpressionSandbox(statics);
  const s = source();
  for (const code of [
    "this.constructor.constructor('return process')()",
    "$json.constructor.constructor('return process')()",
    "$json['constructor']['constructor']('return process')()",
    "$json.__proto__",
    "Function('return process')()",
    "eval('1')",
    "import('fs')",
    "process.env",
    "globalThis.process",
    "require('fs')",
    "__api",
  ]) {
    assert.throws(() => sandbox.evaluate(`={{ ${code} }}`, s, info), (error) => error.code === "expression_error", code);
  }
  // Dynamic property names cannot be checked statically; they stay inside the sandbox realm.
  assert.throws(
    () => sandbox.evaluate("={{ $json[['constr','uctor'].join('')][['constr','uctor'].join('')]('return process')() }}", s, info),
    /Code generation from strings disallowed/,
  );
  assert.throws(
    () => sandbox.evaluate("={{ $input.all[['constr','uctor'].join('')]('return process')() }}", s, info),
    /Code generation from strings disallowed/,
  );
  assert.throws(
    () => sandbox.evaluate("={{ (() => { try { $('Nope').item } catch (e) { return e[['constr','uctor'].join('')][['constr','uctor'].join('')]('return process')() } })() }}", s, info),
    /Code generation from strings disallowed/,
  );
});

test("times out endless loops", () => {
  const sandbox = new ExpressionSandbox(statics, { timeoutMs: 50 });
  assert.throws(() => sandbox.evaluate("={{ (() => { while (true) {} })() }}", source(), info), /timed out/);
  assert.equal(sandbox.evaluate("={{ 1 + 1 }}", source(), info), 2);
});

test("syntax checks and template splitting", () => {
  assert.deepEqual(splitTemplate("a{{ 1 }}b").map((segment) => segment.kind), ["text", "code", "text"]);
  assert.equal(expressionSyntaxError("={{ 1 + }}") !== null, true);
  assert.equal(expressionSyntaxError("={{ $json.a }}"), null);
  assert.equal(expressionSyntaxError("plain"), null);
});
