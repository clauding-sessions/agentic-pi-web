// The Debug panel's start history: bounded, and a running session's entry stays (T10.1/11).
import assert from "node:assert/strict";
import { test } from "node:test";
import { Lifecycles } from "./lifecycle.ts";

test("past 1000 ids the least recently started stopped one is forgotten, never a running one", () => {
  const lifecycles = new Lifecycles();
  lifecycles.started("running", 1);
  lifecycles.started("stopped", 2);
  lifecycles.closed("stopped", 3);
  for (let i = 0; i < 998; i++) lifecycles.started(`s${i}`, 10 + i);
  assert.ok(lifecycles.get("stopped"));
  lifecycles.started("one-more", 5_000);
  assert.equal(lifecycles.get("stopped"), undefined);
  assert.equal(lifecycles.get("running")?.starts, 1);
  // A stopped session that started again counts as running.
  lifecycles.closed("s0", 6_000);
  lifecycles.started("s0", 6_001);
  lifecycles.started("two-more", 7_000);
  assert.ok(lifecycles.get("s0"));
  assert.equal(lifecycles.get("running")?.starts, 1, "with no stopped pi left, nothing is forgotten");
  assert.ok(lifecycles.get("s1"));
});
