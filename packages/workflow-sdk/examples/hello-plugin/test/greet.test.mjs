// How a plugin tests its nodes without Pi Web: the SDK's harness.
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { runNode, runTrigger } = await jiti.import("../../../src/index.ts");
const greet = (await import("../nodes/greet.node.js")).default;
const ticker = (await import("../nodes/ticker.node.js")).default;

test("Greet greets every item, with an expression for the name", async () => {
  const { output } = await runNode(greet, { items: [{ json: { name: "Ada" } }, { json: { name: "Linus" } }], parameters: { greeting: "Hi" } });
  assert.deepEqual(output[0].map((item) => item.json.message), ["Hi, Ada!", "Hi, Linus!"]);
});

test("Ticker emits once when it is activated", async () => {
  const run = await runTrigger(ticker, { parameters: { label: "now" } });
  assert.deepEqual(run.emitted.map((entry) => entry.items[0].json), [{ label: "now" }]);
  await run.deactivate();
});
