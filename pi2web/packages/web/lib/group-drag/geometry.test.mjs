import assert from "node:assert/strict";
import test from "node:test";
import { autoScrollDelta, ghostTopFor } from "./geometry.ts";

test("auto-scroll speeds up toward an edge and is still in the middle", () => {
  assert.equal(autoScrollDelta(300, 100, 500, 32, 14), 0);
  assert.equal(autoScrollDelta(132, 100, 500, 32, 14), 0, "the band's inner edge");
  assert.equal(autoScrollDelta(120, 100, 500, 32, 14), -6);
  assert.equal(autoScrollDelta(100, 100, 500, 32, 14), -14);
  assert.equal(autoScrollDelta(20, 100, 500, 32, 14), -14, "full speed above the list");
  assert.equal(autoScrollDelta(480, 100, 500, 32, 14), 6);
  assert.equal(autoScrollDelta(900, 100, 500, 32, 14), 14, "full speed below it");
  assert.equal(autoScrollDelta(20, 0, 40, 32, 14), 0, "a short list's bands share its middle");
  assert.equal(autoScrollDelta(1, 0, 40, 32, 14), -14);
  assert.equal(autoScrollDelta(Number.NaN, 100, 500, 32, 14), 0);
  assert.equal(autoScrollDelta(120, 100, 100, 32, 14), 0, "no box");
});

test("the drag ghost follows the pointer and moves only to keep clear of it and of the drop line", () => {
  // A list visible from 100 to 500, a 22px ghost, 8px from the line.
  const place = (pointerY, lineY, pointerGap = 8) => ghostTopFor({ pointerY, lineY, ghostHeight: 22, pointerGap, lineGap: 8, minTop: 100, maxTop: 478 });
  assert.equal(place(300, null), 270, "no drop target: its bottom 8px above the pointer");
  assert.equal(place(300, 310), 270, "a line below the pointer is never in the way above it");
  // A line far from the pointer, above or below, leaves the ghost by the pointer.
  for (const lineY of [110, 150, 230, 400, 470]) assert.equal(place(300, lineY), 270, `line at ${lineY}`);
  for (let pointerY = 170; pointerY <= 300; pointerY += 10) {
    assert.equal(place(pointerY, 132), pointerY - 30, `pointer at ${pointerY}, the line well above it`);
  }
  // A line just above the pointer: above the line, the nearest top clear of it.
  assert.equal(place(300, 290), 260);
  assert.equal(place(140, 132), 102, "as close above the line as it gets");
  assert.equal(place(300, 290, 28), 250, "a finger's larger gap already clears it");
  assert.equal(place(300, 260, 28), 230);
  // Near the top there is no room above: below the pointer, and below a line just under it.
  assert.equal(place(120, 104), 128, "below the pointer");
  assert.equal(place(110, 126), 134, "below the line just under the pointer");
  assert.equal(place(130, 100), 138, "no room above a line at the very top");
  assert.equal(place(130, null), 100, "exactly enough room above");
  assert.equal(place(129, null), 137);
  // A line scrolled out of view cannot be covered: the pointer alone counts.
  assert.equal(place(150, 60), 120, "a line above the visible top");
  assert.equal(place(450, 560), 420, "a line below the visible bottom");
  // Kept in the list: a pointer past either end of it.
  assert.equal(place(620, null), 478, "the pointer past the bottom");
  assert.equal(place(490, 497), 460, "a line at the bottom still has the ghost above it");
  assert.equal(place(80, 103), 111, "the pointer over the pinned section: under the band's first line");
  assert.equal(place(40, null), 100, "the pointer above the list");
});

test("the drag ghost uses the room beside the pointer before covering anything", () => {
  const place = (pointerY, lineY, minTop, maxTop) => ghostTopFor({ pointerY, lineY, ghostHeight: 22, pointerGap: 8, lineGap: 8, minTop, maxTop });
  // A short list (100..320) and a tall block: below the pointer, far from the line at its bottom.
  assert.equal(place(110, 300, 100, 298), 118);
  // The pointer near the bottom, the line near the top (a block past "show more"): above the pointer.
  assert.equal(place(790, 110, 100, 778), 760);
  // Too short for both: over the pointer rather than the line.
  assert.equal(place(105, 140, 100, 130), 100);
  // Nothing in the list clear of the line: kept in it, by the pointer.
  assert.equal(place(105, 112, 100, 110), 100);
  assert.equal(place(105, null, 100, 90), 100, "a list shorter than the ghost keeps its top");
});
