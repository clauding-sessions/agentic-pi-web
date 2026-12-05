import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// The file explorer's model: open-folder sets, moves, changed folders, search trees, reports.

const jiti = createJiti(import.meta.url, { interopDefault: true, tsconfigPaths: true });
const explorer = await jiti.import("./file-explorer.ts");
const { canMoveInto, changeRowLabel, changedDirectories, changesByRelativePath, conflictQuestion, isSameOrInside, matchDirectories, remapPaths, searchResultNodes, uploadSummary, withPath, withPaths } = explorer;
const t = (key, params) => (params ? `${key} ${JSON.stringify(params)}` : key);
const status = (filePath) => ({ filePath, status: "modified" });

test("tells a path inside a folder from a sibling with the same prefix", () => {
  assert.equal(isSameOrInside("/p/src/a.ts", "/p/src"), true);
  assert.equal(isSameOrInside("/p/src", "/p/src/"), true);
  assert.equal(isSameOrInside("/p/srcs/a.ts", "/p/src"), false);
});

test("adds and removes open folders without touching the set it was given", () => {
  const open = new Set(["/p/a"]);
  assert.deepEqual([...withPath(open, "/p/b", true)], ["/p/a", "/p/b"]);
  assert.deepEqual([...withPath(open, "/p/a", false)], []);
  assert.deepEqual([...open], ["/p/a"]);
  assert.equal(withPaths(open, ["/p/a"]), open, "nothing new: the same set");
  assert.deepEqual([...withPaths(open, ["/p/a", "/p/c"])], ["/p/a", "/p/c"]);
});

test("keeps a moved folder and its open subfolders open under the new path", () => {
  const open = new Set(["/p/old", "/p/old/sub", "/p/other"]);
  assert.deepEqual([...remapPaths(open, "/p/old", "/p/new")], ["/p/new", "/p/new/sub", "/p/other"]);
  assert.equal(remapPaths(open, "/p/none", "/p/x"), open);
});

test("lets a dragged entry land anywhere but its own folder or inside itself", () => {
  assert.equal(canMoveInto(null, "/p"), false);
  assert.equal(canMoveInto("/p/a/file.txt", "/p/a"), false, "its own folder");
  assert.equal(canMoveInto("/p/a", "/p/a/sub"), false, "inside itself");
  assert.equal(canMoveInto("/p/a/file.txt", "/p/b"), true);
});

test("marks every folder from a changed file up to the project", () => {
  const folders = changedDirectories("/p", [status("/p/src/lib/a.ts"), status("/p/b.ts")]);
  assert.deepEqual([...folders].sort(), ["/p", "/p/src", "/p/src/lib"]);
  assert.deepEqual([...changesByRelativePath("/p", [status("/p/src/a.ts")]).keys()], ["src/a.ts"]);
});

test("opens the folders a search's matches are in and builds their tree", () => {
  assert.deepEqual([...matchDirectories("/p", ["src/lib/a.ts", "b.ts"])], ["/p/src", "/p/src/lib"]);
  const [src] = searchResultNodes("/p", ["src/a.ts"]);
  assert.equal(src.fullPath, "/p/src");
  assert.equal(src.isDir, true);
  assert.equal(src.children[0].fullPath, "/p/src/a.ts");
  assert.equal(src.children[0].loaded, true);
});

test("splits a changed file's row into its folder part and its name", () => {
  assert.deepEqual(changeRowLabel("src/lib/a.ts", "a.ts", false), { directory: "src/lib/", name: "a.ts" });
  assert.deepEqual(changeRowLabel("a.ts", "a.ts", false), { directory: "", name: "a.ts" });
  assert.deepEqual(changeRowLabel("src/a.ts", "a.ts", true), { directory: "", name: "a.ts" });
});

test("reports an upload's counts, failures and notes, and the top entries it added", () => {
  const summary = uploadSummary({ uploaded: ["docs/a.md", "docs/b.md", "c.txt"], skipped: ["d.txt"], errors: [{ name: "e.bin", error: "too big" }] }, ["note"], t);
  assert.deepEqual(summary.parts, [
    'files.uploadedCount {"count":3}',
    'files.skippedCount {"count":1}',
    'files.failedCount {"count":1}: e.bin (too big)',
    "note",
  ]);
  assert.deepEqual(summary.added, [{ path: "docs", isDir: true }, { path: "c.txt", isDir: false }]);
  assert.equal(summary.failed, true);
  assert.equal(uploadSummary({ uploaded: ["a"] }, [], t).failed, false);
});

test("asks about conflicts and names the files that cannot be replaced", () => {
  assert.equal(conflictQuestion(["a"], [], t), 'files.conflictSummary {"count":1,"countSuffix":"","files":"a"}');
  assert.match(conflictQuestion(["a", "b"], ["b"], t), /countSuffix":"s".* · files\.cannotReplace \{"files":"b"\}/);
});

test("turns a listing into nodes: a folder lists itself later, a file is complete", () => {
  const [folder, file] = explorer.fileNodes("/p", [
    { name: "src", isDir: true, size: 0, modified: "", outsideLinkTarget: "/elsewhere" },
    { name: "debug.log", isDir: false, size: 3, modified: "", hidden: "ignored" },
  ]);
  assert.deepEqual(folder, { name: "src", fullPath: "/p/src", isDir: true, size: 0, children: [], loaded: false, outsideLinkTarget: "/elsewhere", outsideLinkEncloses: undefined, hidden: undefined });
  assert.equal(file.fullPath, "/p/debug.log");
  assert.equal(file.loaded, true);
  assert.equal(file.children, undefined);
  assert.equal(file.hidden, "ignored");
});
