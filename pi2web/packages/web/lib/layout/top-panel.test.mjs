import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, tsconfigPaths: true });
const { topPanelPosition } = await jiti.import("./top-panel.ts");

test("a top panel opens under the bar at its width; the Agents switcher keeps to a column", () => {
  const bar = { bottom: 44, left: 280, width: 900 };
  assert.deepEqual(topPanelPosition("session", bar), { top: 44, left: 280, width: 900 });
  assert.deepEqual(topPanelPosition("agents", bar), { top: 44, left: 280, width: 420 });
  assert.deepEqual(topPanelPosition("agents", { ...bar, width: 360 }), { top: 44, left: 280, width: 360 });
});
