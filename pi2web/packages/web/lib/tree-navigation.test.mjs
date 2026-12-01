import assert from "node:assert/strict";
import test from "node:test";
import { showsOtherBranch, TREE_NAVIGATION } from "./tree-navigation.ts";

test("until pi's leaf can move, only a branch other than pi's own counts as another", () => {
  assert.equal(TREE_NAVIGATION, false);
  assert.equal(showsOtherBranch("a2", "a1"), true);
  assert.equal(showsOtherBranch("a2", "a2"), false);
  assert.equal(showsOtherBranch(null, "a1"), false, "a new session has no leaf yet");
  assert.equal(showsOtherBranch("a2", null), false);
});
