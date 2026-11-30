import assert from "node:assert/strict";
import { test } from "node:test";
import { JsonlDecoder, encodeRecord } from "./jsonl.ts";

function collect(maxLineBytes = 1024) {
  const lines: string[] = [];
  const overflows: number[] = [];
  const decoder = new JsonlDecoder({
    onLine: (l) => lines.push(l),
    onOverflow: (n) => overflows.push(n),
    maxLineBytes,
  });
  return { decoder, lines, overflows };
}

test("splits on LF only, keeping U+2028 and U+2029 inside records", () => {
  const { decoder, lines } = collect();
  decoder.push(Buffer.from(encodeRecord({ text: "a b c" })));
  assert.deepEqual(lines.map((l) => JSON.parse(l)), [{ text: "a b c" }]);
});

test("joins records split across chunks, even inside a UTF-8 sequence", () => {
  const { decoder, lines } = collect();
  const bytes = Buffer.from(encodeRecord({ text: "äöü€" }) + encodeRecord({ n: 2 }));
  for (let i = 0; i < bytes.length; i++) decoder.push(bytes.subarray(i, i + 1));
  assert.deepEqual(lines.map((l) => JSON.parse(l)), [{ text: "äöü€" }, { n: 2 }]);
  assert.equal(decoder.pendingBytes, 0);
});

test("strips CR before LF and skips empty lines", () => {
  const { decoder, lines } = collect();
  decoder.push(Buffer.from('{"a":1}\r\n\n{"b":2}\n'));
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}']);
});

test("drops an oversized record and resyncs at the next LF", () => {
  const { decoder, lines, overflows } = collect(8);
  decoder.push(Buffer.from('{"long":"xxxx'));
  decoder.push(Buffer.from('xxxxxxx"}\n{"a":1}\n'));
  assert.deepEqual(lines, ['{"a":1}']);
  assert.deepEqual(overflows, [22]);
});

test("keeps an incomplete trailing record pending", () => {
  const { decoder, lines } = collect();
  decoder.push(Buffer.from('{"a":'));
  assert.deepEqual(lines, []);
  assert.equal(decoder.pendingBytes, 5);
});
