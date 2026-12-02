import assert from "node:assert/strict";
import test from "node:test";
import { showsOtherBranch, TREE_NAVIGATION } from "./tree-navigation.ts";

test("pi's leaf moves with the branch shown (T7.2), so no branch is read only", () => {
  assert.equal(TREE_NAVIGATION, true);
  assert.equal(showsOtherBranch("a2", "a1"), false);
  assert.equal(showsOtherBranch("a2", "a2"), false);
  assert.equal(showsOtherBranch(null, "a1"), false);
});
