import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { deleteConfirmTitle, sessionRowTitle } = await jiti.import("./title.ts");

test("a row's title and its delete confirmation's short form", () => {
  assert.equal(sessionRowTitle({ id: "abcdef1234567890", name: "", firstMessage: "" }), "abcdef123456");
  assert.equal(sessionRowTitle({ id: "x", name: "Named", firstMessage: "hi" }), "Named");
  assert.equal(deleteConfirmTitle("short"), "short");
  assert.equal(deleteConfirmTitle("a".repeat(30)), `${"a".repeat(22)}…`);
});
