import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { deleteConfirmTitle, sessionRowTitle, toastTitle } = await jiti.import("./title.ts");

test("a row's title and its delete confirmation's short form", () => {
  assert.equal(sessionRowTitle({ id: "abcdef1234567890", name: "", firstMessage: "" }), "abcdef123456");
  assert.equal(sessionRowTitle({ id: "x", name: "Named", firstMessage: "hi" }), "Named");
  assert.equal(deleteConfirmTitle("short"), "short");
  assert.equal(deleteConfirmTitle("a".repeat(30)), `${"a".repeat(22)}…`);
});

test("a toast quotes a title up to 28 characters", () => {
  assert.equal(toastTitle("a".repeat(28)), "a".repeat(28));
  assert.equal(toastTitle("a".repeat(29)), `${"a".repeat(28)}…`);
});
