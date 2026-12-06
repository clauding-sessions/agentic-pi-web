import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { importSystemPi, skipWithoutPi } from "../../test-support/system-pi.mjs";

const jiti = createJiti(import.meta.url);
const { parseStreamingJson, completePartialJson } = await jiti.import("./streaming-json.ts");

test("complete JSON parses as it is", () => {
  assert.deepEqual(parseStreamingJson('{"path":"a.ts","n":2}'), { path: "a.ts", n: 2 });
  assert.deepEqual(parseStreamingJson(undefined), {});
  assert.deepEqual(parseStreamingJson("  "), {});
});

test("a value being written is shown so far", () => {
  assert.deepEqual(parseStreamingJson('{"path":"src/a'), { path: "src/a" });
  assert.deepEqual(parseStreamingJson('{"path":"a.ts","content":"line 1\\nline'), { path: "a.ts", content: "line 1\nline" });
  assert.deepEqual(parseStreamingJson('{"items":["a","b'), { items: ["a", "b"] });
  assert.deepEqual(parseStreamingJson('{"a":{"b":"c'), { a: { b: "c" } });
});

test("a key cut short is left out; a number or literal at the end counts so far, as in pi", () => {
  assert.deepEqual(parseStreamingJson('{"path":"a.ts","con'), { path: "a.ts" });
  assert.deepEqual(parseStreamingJson('{"path":"a.ts","content":'), { path: "a.ts" });
  assert.deepEqual(parseStreamingJson('{"n":12'), { n: 12 });
  assert.deepEqual(parseStreamingJson('{"n":12.5'), { n: 12.5 });
  assert.deepEqual(parseStreamingJson('{"n":1e'), { n: 1 });
  assert.deepEqual(parseStreamingJson('{"n":-'), {});
  assert.deepEqual(parseStreamingJson('{"x":[1,-2.'), { x: [1] });
  assert.deepEqual(parseStreamingJson('{"command":"cd '), { command: "cd" });
  assert.deepEqual(parseStreamingJson('{"ok":tr'), { ok: true });
  assert.deepEqual(parseStreamingJson('{"v":n'), { v: null });
  assert.deepEqual(parseStreamingJson('{"ok":true,"x":[1,2'), { ok: true, x: [1, 2] });
  assert.deepEqual(parseStreamingJson("{"), {});
});

test("an escape cut short is dropped, an escaped backslash kept", () => {
  assert.deepEqual(parseStreamingJson('{"s":"a\\'), { s: "a" });
  assert.deepEqual(parseStreamingJson('{"s":"a\\u00'), { s: "a" });
  assert.deepEqual(parseStreamingJson('{"s":"a\\\\'), { s: "a\\" });
  assert.deepEqual(parseStreamingJson('{"s":"\\u00e9t'), { s: "ét" });
});

test("raw control characters in strings are repaired, as pi does", () => {
  assert.deepEqual(parseStreamingJson('{"s":"a\tb"}'), { s: "a\tb" });
  assert.deepEqual(parseStreamingJson('{"s":"a\nb'), { s: "a\nb" });
});

test("nothing usable gives an empty object", () => {
  assert.equal(completePartialJson('"just a key'), '"just a key"');
  assert.deepEqual(parseStreamingJson("not json"), {});
});

test("every prefix of typical arguments reads as pi's own parseStreamingJson reads it", { skip: skipWithoutPi }, async () => {
  const { parseStreamingJson: piParse } = await importSystemPi("@earendil-works/pi-ai", "dist/utils/json-parse.js");
  const samples = [
    JSON.stringify({ command: 'cd /tmp\nls -l "a b"', timeout: 30 }),
    JSON.stringify({ path: "src/a.ts", edits: [{ oldText: "x\ty", newText: "é\\z" }], replaceAll: false, n: null }),
    JSON.stringify({ items: [1, -2.5, 3e2, true, false], nested: { a: { b: "c" } }, e: 1.5e-3 }),
    '{"content":"line\\u00e9\\n  \\"q\\" \\\\ end"}',
    '{ "a" : [ 1 , 2 ] , "b" : "x" }',
  ];
  for (const sample of samples) {
    for (let end = 1; end <= sample.length; end++) {
      const text = sample.slice(0, end);
      assert.deepEqual(parseStreamingJson(text), piParse(text), text);
    }
  }
});
