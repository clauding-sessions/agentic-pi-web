import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// Through jiti: the module imports others without extensions.
const jiti = createJiti(import.meta.url);
const { resolveLocalFilePath, resolveLocalFileHref } = await jiti.import("./file-links.ts");

test("parent segments cannot consume the Windows drive or UNC share root", () => {
  assert.equal(resolveLocalFilePath("C:/../notes.txt"), "C:/notes.txt");
  assert.equal(resolveLocalFilePath("C:/work/../../notes.txt"), "C:/notes.txt");
  assert.equal(resolveLocalFilePath("C:/"), "C:/");
  assert.equal(resolveLocalFilePath("\\\\server\\share\\..\\notes.txt"), "//server/share/notes.txt");
  assert.equal(resolveLocalFileHref("file:///C:/work/../../notes.txt"), "C:/notes.txt");
  assert.equal(resolveLocalFilePath("/work/../../notes.txt"), "/notes.txt");
});
