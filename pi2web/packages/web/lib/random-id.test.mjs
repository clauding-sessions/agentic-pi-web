import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, tsconfigPaths: true });
const { randomId } = await jiti.import("./random-id.ts");
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test("ids are random v4 UUIDs, also where the browser offers no randomUUID (plain HTTP)", () => {
  assert.match(randomId(), UUID_V4);
  assert.notEqual(randomId(), randomId());
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  const real = globalThis.crypto;
  // An insecure context: getRandomValues only.
  Object.defineProperty(globalThis, "crypto", { value: { getRandomValues: (array) => real.getRandomValues(array) }, configurable: true });
  try {
    const ids = new Set(Array.from({ length: 100 }, () => randomId()));
    assert.equal(ids.size, 100);
    for (const id of ids) assert.match(id, UUID_V4);
  } finally {
    Object.defineProperty(globalThis, "crypto", original);
  }
});
