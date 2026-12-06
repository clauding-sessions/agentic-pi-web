import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, tsconfigPaths: true });
const { randomId } = await jiti.import("./random-id.ts");

test("ids are unique, also where the browser offers no randomUUID (plain HTTP)", () => {
  assert.notEqual(randomId(), randomId());
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true });
  try {
    const ids = new Set(Array.from({ length: 100 }, () => randomId()));
    assert.equal(ids.size, 100);
    assert.match([...ids][0], /^[0-9a-z]+-[0-9a-z]+-[0-9a-z]+$/);
  } finally {
    Object.defineProperty(globalThis, "crypto", original);
  }
});
