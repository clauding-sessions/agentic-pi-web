// `ext:` selectors (extension-selectors.ts, Pi Web's rule): names by folder,
// basename or package, one tool or all, `*`, a deny list with the same
// spellings, and names that more than one source claims address nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { selectExtensionTools, type ExtensionLike } from "./extension-selectors.ts";

const kettle: ExtensionLike = { path: "/agent/extensions/kettle.ts", sourceInfo: { source: "auto", origin: "top-level" }, tools: ["boil", "pour"] };
const graph: ExtensionLike = { path: "/pkgs/node_modules/@acme/codegraph/index.ts", sourceInfo: { source: "npm:@acme/codegraph@1.2.3", origin: "package" }, tools: ["graph_query"] };
const other: ExtensionLike = { path: "/project/.pi/extensions/index.ts", sourceInfo: { source: "auto", origin: "top-level" }, tools: ["other"] };
const another: ExtensionLike = { path: "/agent/x/index.ts", sourceInfo: { source: "auto", origin: "top-level" }, tools: ["another"] };
const all = [kettle, graph, other, another];

test("a selector names an extension by basename or package name, with or without scope, or one of its tools", () => {
  assert.deepEqual(selectExtensionTools(all, ["ext:kettle"]), ["boil", "pour"]);
  assert.deepEqual(selectExtensionTools(all, ["ext:kettle/pour"]), ["pour"]);
  assert.deepEqual(selectExtensionTools(all, ["ext:@acme/codegraph"]), ["graph_query"]);
  assert.deepEqual(selectExtensionTools(all, ["EXT:codegraph/*"]), ["graph_query"]);
  assert.deepEqual(selectExtensionTools(all, []), []);
});

test("a name more than one source claims addresses nothing; `*` takes every extension; a deny wins", () => {
  assert.deepEqual(selectExtensionTools(all, ["ext:index"]), [], "two unrelated index.ts files");
  assert.deepEqual(selectExtensionTools(all, ["ext:local"]), [], "a source constant is no name");
  assert.deepEqual(selectExtensionTools(all, ["ext:*"], ["ext:kettle/boil"]).sort(), ["another", "graph_query", "other", "pour"]);
  assert.deepEqual(selectExtensionTools(all, ["ext:@acme/codegraph"], ["ext:codegraph"]), [], "a deny in another spelling covers it");
  assert.deepEqual(selectExtensionTools(all, ["ext:kettle"], ["ext:*"]), []);
});
