import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { activeNodeAt, isTargetRendered, layoutNodes, minimapTargetTop, nearestNodeAt } = await jiti.import("./chat-minimap.ts");
const { previewHeadingIndex } = await jiti.import("../markdown/preview-outline.ts");

const turn = (scrollTop, elements = []) => ({
  userMessage: { role: "user", content: "q" },
  assistantPreviews: elements.map((element) => ({ markdown: "a", element })),
  scrollTop,
  toolCount: 0,
});
const nodes = (tops) => tops.map((scrollTop, index) => ({ topRatio: 0, targetTurn: turn(scrollTop), index }));

test("the active turn is the measured one closest to the reading position", () => {
  assert.equal(activeNodeAt(nodes([0, 500, 1000]), 620), 1);
  assert.equal(activeNodeAt(nodes([null, 900]), 0), 1, "an unmeasured turn is never active");
  assert.equal(activeNodeAt(nodes([null]), 0), null);
});

test("the pointer finds a node anywhere while they fill the rail, only near one while spread out", () => {
  const spread = layoutNodes(nodes([0, 1]), 600);
  assert.equal(spread.fillsHeight, false);
  assert.equal(nearestNodeAt(spread, 600, 12 / 600)?.index, 0);
  assert.equal(nearestNodeAt(spread, 600, 62 / 600)?.index, 1);
  assert.equal(nearestNodeAt(spread, 600, 0.9), null, "far below the last node");
  const packed = layoutNodes(nodes(Array(40).fill(0)), 400);
  assert.equal(packed.fillsHeight, true);
  assert.equal(nearestNodeAt(packed, 400, 1)?.index, 39);
  assert.equal(nearestNodeAt(layoutNodes([], 400), 400, 0.5), null);
});

test("a target is on the page once its message is, and its top is measured in the chat's content", () => {
  const scrollEl = { scrollTop: 100, getBoundingClientRect: () => ({ top: 50 }) };
  const heading = { getBoundingClientRect: () => ({ top: 450 }) };
  const answer = {
    getBoundingClientRect: () => ({ top: 250 }),
    querySelectorAll: () => ({ item: (index) => (index === 0 ? heading : null) }),
  };
  const shown = turn(30, [answer]);
  assert.equal(isTargetRendered(turn(null), { kind: "user" }), false);
  assert.equal(isTargetRendered(turn(null, [null]), { kind: "assistant", assistantIndex: 0 }), false);
  assert.equal(isTargetRendered(shown, { kind: "heading", assistantIndex: 0, headingIndex: 3 }), true);
  assert.equal(minimapTargetTop(shown, { kind: "user" }, scrollEl), 30);
  assert.equal(minimapTargetTop(shown, { kind: "assistant", assistantIndex: 0 }, scrollEl), 300);
  assert.equal(minimapTargetTop(shown, { kind: "heading", assistantIndex: 0, headingIndex: 0 }, scrollEl), 500);
  assert.equal(minimapTargetTop(shown, { kind: "heading", assistantIndex: 0, headingIndex: 3 }, scrollEl), null, "a heading that is gone");
});

test("a preview heading's number is read back from either property spelling", () => {
  assert.equal(previewHeadingIndex({ properties: { dataPreviewHeadingIndex: 2 } }), 2);
  assert.equal(previewHeadingIndex({ properties: { "data-preview-heading-index": "4" } }), 4);
  assert.equal(previewHeadingIndex({ properties: { dataPreviewHeadingIndex: "x" } }), null);
  assert.equal(previewHeadingIndex(undefined), null);
});
