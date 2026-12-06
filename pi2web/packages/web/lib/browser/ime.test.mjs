import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { isImeKey } = await createJiti(import.meta.url).import("./ime.ts");

test("a key an input method keeps: React's nativeEvent, a DOM event, or Safari's keyCode 229", () => {
  assert.equal(isImeKey({ nativeEvent: { isComposing: true }, keyCode: 13 }), true);
  assert.equal(isImeKey({ isComposing: true }), true);
  assert.equal(isImeKey({ keyCode: 229 }), true);
  assert.equal(isImeKey({ nativeEvent: { isComposing: false }, keyCode: 13 }), false);
});
