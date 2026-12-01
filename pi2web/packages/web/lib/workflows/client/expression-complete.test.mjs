import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// 03-expressions.md §5: autocomplete sources and drag-mapping.
const jiti = createJiti(import.meta.url, { interopDefault: true });
const { completeExpression, mappingExpression, insertIntoValue } = await jiti.import("./expression-complete.ts");
const { schemaOf } = await jiti.import("./data-view.ts");

const items = [{ json: { name: "Ada", address: { city: "London", zip: 1 }, tags: ["a"], "my field": true } }];
const context = {
  fields: schemaOf(items),
  nodes: ["Webhook", "Edit Fields", "Bob's node"],
  nodeFields: (name) => (name === "Webhook" ? schemaOf([{ json: { body: { id: 7 } } }]) : []),
};

const labels = (result) => result?.options.map((option) => option.label) ?? [];

test("roots after $ inside {{ }} only", () => {
  assert.equal(completeExpression("$js", 3, context), null);
  const result = completeExpression("{{ $js", 6, context);
  assert.deepEqual(labels(result), ["$json"]);
  assert.equal(result.from, 3);
  assert.ok(labels(completeExpression("{{ $", 4, context)).includes("$vars"));
  assert.equal(completeExpression("{{ $json }} $", 13, context), null);
});

test("fields of $json, nested paths, keys that need brackets", () => {
  assert.deepEqual(labels(completeExpression("{{ $json.", 9, context)), ["name", "address", "tags", "my field"]);
  assert.equal(completeExpression("{{ $json.", 9, context).options[3].apply, "[\"my field\"]");
  assert.deepEqual(labels(completeExpression("{{ $json.address.c", 18, context)), ["city", "compact()"]);
  const methods = labels(completeExpression("{{ $json.name.", 14, context));
  assert.ok(methods.includes("toUpperCase()") && methods.includes("isEmpty()"));
  assert.ok(labels(completeExpression("{{ $json.tags.", 14, context)).includes("first()"));
});

test("node names after $(' and that node's fields", () => {
  const names = completeExpression("{{ $('W", 7, context);
  assert.deepEqual(labels(names), ["Webhook"]);
  assert.equal(names.options[0].apply, "Webhook').item.json");
  assert.equal(completeExpression("{{ $('Bo", 8, context).options[0].apply, "Bob\\'s node').item.json");
  assert.equal(labels(completeExpression("{{ $('Webhook').item.json.body.", 31, context))[0], "id");
});

test("DateTime methods after $now", () => {
  assert.ok(labels(completeExpression("{{ $now.f", 9, context)).includes("format('yyyy-LL-dd')"));
});

test("drag-mapping: direct parent uses $json, others $('Node'); a fixed value becomes an expression", () => {
  assert.equal(mappingExpression("address.city", "Webhook", true), "{{ $json.address.city }}");
  assert.equal(mappingExpression("body.id", "Webhook", false), "{{ $('Webhook').item.json.body.id }}");
  assert.equal(mappingExpression("[\"my field\"]", "A", true), "{{ $json[\"my field\"] }}");
  assert.equal(mappingExpression("x", "It's", false), "{{ $('It\\'s').item.json.x }}");
  assert.equal(insertIntoValue("Hello ", "{{ $json.name }}"), "=Hello {{ $json.name }}");
  assert.equal(insertIntoValue("=a  b", "{{ $json.x }}", 2), "=a {{ $json.x }} b");
  assert.equal(insertIntoValue(undefined, "{{ $json.x }}"), "={{ $json.x }}");
});
