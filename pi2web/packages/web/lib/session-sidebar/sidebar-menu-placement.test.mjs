import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { elementMenuAnchor, placeSidebarMenu } = await createJiti(import.meta.url).import("./sidebar-menu-placement.ts");

test("desktop placement: at a point, flipping like a native context menu, then clamped", () => {
  const viewport = { left: 0, top: 0, width: 1000, height: 800 };
  const size = { width: 200, height: 180 };
  assert.deepEqual(placeSidebarMenu({ kind: "point", x: 100, y: 120 }, size, viewport), { left: 100, top: 120 });
  assert.deepEqual(placeSidebarMenu({ kind: "point", x: 900, y: 700 }, size, viewport), { left: 700, top: 520 });
  // No room on either side: clamped 8px inside the viewport.
  assert.deepEqual(placeSidebarMenu({ kind: "point", x: 150, y: 100 }, size, { left: 0, top: 0, width: 300, height: 250 }), { left: 92, top: 62 });
  // The visual viewport may be scrolled or zoomed inside the layout viewport.
  assert.deepEqual(placeSidebarMenu({ kind: "point", x: 0, y: 0 }, size, { left: 40, top: 300, width: 400, height: 400 }), { left: 48, top: 308 });
});

test("desktop placement: below a button, aligned by edge, flipping above when it does not fit", () => {
  const viewport = { left: 0, top: 0, width: 1000, height: 800 };
  const size = { width: 208, height: 150 };
  const rect = { left: 220, top: 100, right: 242, bottom: 122 };
  assert.deepEqual(placeSidebarMenu({ kind: "rect", rect, align: "start" }, size, viewport), { left: 220, top: 126 });
  assert.deepEqual(placeSidebarMenu({ kind: "rect", rect, align: "end" }, size, viewport), { left: 34, top: 126 });
  const low = { left: 220, top: 700, right: 242, bottom: 722 };
  assert.deepEqual(placeSidebarMenu({ kind: "rect", rect: low, align: "end" }, size, viewport), { left: 34, top: 546 });
  // A button near the left edge with end alignment is clamped to the margin.
  const edge = { left: 10, top: 100, right: 32, bottom: 122 };
  assert.deepEqual(placeSidebarMenu({ kind: "rect", rect: edge, align: "end" }, size, viewport), { left: 8, top: 126 });
  // Too tall for either side: stays below, clamped to the bottom margin.
  const tall = { width: 208, height: 700 };
  assert.deepEqual(placeSidebarMenu({ kind: "rect", rect, align: "start" }, tall, viewport), { left: 220, top: 92 });
});

test("a menu opens beside an element, lined up with the edge asked for", () => {
  const element = { getBoundingClientRect: () => ({ left: 1, top: 2, right: 3, bottom: 4, width: 2, height: 2 }) };
  assert.deepEqual(elementMenuAnchor(element, "end"), { kind: "rect", rect: { left: 1, top: 2, right: 3, bottom: 4 }, align: "end" });
});
