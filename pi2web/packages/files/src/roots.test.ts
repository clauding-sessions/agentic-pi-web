import assert from "node:assert/strict";
import { test } from "node:test";
import { FileRoots } from "./roots.ts";

test("the session folders are asked once per few seconds; chosen folders stay", async () => {
  let asked = 0;
  let base = ["/a", "relative", "/b/../c"];
  const roots = new FileRoots(async () => {
    asked++;
    return base;
  }, { ttlMs: 50 });
  // Concurrent requests share one scan.
  const [first] = await Promise.all([roots.get(), roots.get()]);
  assert.deepEqual([...first], ["/a", "/c"]);
  assert.equal(asked, 1);
  roots.allow("/chosen/");
  assert.ok((await roots.get()).has("/chosen"));
  base = ["/d"];
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual([...(await roots.get())], ["/d", "/chosen"]);
  assert.equal(asked, 2);
});
