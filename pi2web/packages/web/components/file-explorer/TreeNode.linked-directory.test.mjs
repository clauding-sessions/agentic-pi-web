import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { TreeNode } = await jiti.import("./TreeNode.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

const source = await readFile(new URL("../../hooks/file-explorer/useFolderListing.ts", import.meta.url), "utf8");

function renderNode(node, { open = true } = {}) {
  const tree = {
    cwd: "/hub",
    onOpenFile() {},
    expandedPaths: new Set(open ? [node.fullPath] : []),
    onToggleExpanded() {},
    highlightedPaths: new Set(),
    gitStatusByPath: new Map(),
    changedDirectoryPaths: new Set(),
  };
  return renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(TreeNode, { node, depth: 0, tree })));
}

const linkedNode = {
  name: "linked",
  fullPath: "/hub/linked",
  isDir: true,
  size: 0,
  children: [],
  loaded: false,
  outsideLinkTarget: "/elsewhere/project",
};

test("an expanded link that leaves the project names its target and offers to allow it", () => {
  const html = renderNode(linkedNode);
  assert.match(html, /Links to \/elsewhere\/project, outside this project/);
  assert.match(html, /<button type="button" title="Browse \/elsewhere\/project until Pi2Web restarts[^"]*"[^>]*>Allow browsing<\/button>/);
  assert.doesNotMatch(html, />empty</);
});

test("a collapsed link that leaves the project is marked on its row", () => {
  const html = renderNode(linkedNode, { open: false });
  assert.match(html, /aria-label="Links to \/elsewhere\/project, outside this project"/);
  assert.doesNotMatch(html, /Allow browsing/);
});

test("ordinary directories render no link notice", () => {
  const html = renderNode({ ...linkedNode, outsideLinkTarget: undefined, loaded: true });
  assert.doesNotMatch(html, /outside this project|Allow browsing/);
  assert.match(html, />Empty folder</);
});

test("a link that encloses the project or home folder warns and confirms before allowing", () => {
  const html = renderNode({ ...linkedNode, outsideLinkTarget: "/", outsideLinkEncloses: true });
  assert.match(html, /That folder contains this project or your home folder\./);
  assert.doesNotMatch(renderNode(linkedNode), /contains this project/);
  assert.match(source, /if \(node\.outsideLinkEncloses && !window\.confirm\(t\("files\.allowEnclosingLinkConfirm"/);
});
