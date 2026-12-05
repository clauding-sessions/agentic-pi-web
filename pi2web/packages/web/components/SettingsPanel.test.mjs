import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const cssSource = await readFile(new URL("../app/settings.css", import.meta.url), "utf8");
const loginSource = await readFile(new URL("../app/pages/LoginPage.tsx", import.meta.url), "utf8");

test("the trust dialog Settings › MCP opens stacks above Settings", () => {
  const zIndex = (selector) => Number(cssSource.match(new RegExp(`\\${selector} \\{[^}]*z-index: (\\d+);`))?.[1]);
  assert.ok(zIndex(".project-trust-backdrop") > zIndex(".settings-dialog-backdrop"));
});

test("signing out removes the stored drafts once the server signed out", async () => {
  const signOutSource = await readFile(new URL("./settings-general/SignOutSection.tsx", import.meta.url), "utf8");
  assert.match(
    signOutSource,
    /await signOut\(\);\n(?:\s*\/\/[^\n]*\n)*\s*clearStoredDrafts\(\);\n\s*window\.location\.replace\("\/login"\);/,
  );
  // signOut() resolves only once the server signed out.
  const { signOut } = await createJiti(import.meta.url).import("../lib/api/web-auth.ts");
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(null, { status: 500 });
    await assert.rejects(signOut(), { message: "HTTP 500" });
    globalThis.fetch = async () => new Response(null, { status: 204 });
    await signOut();
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the login page returns only to a destination safeLoginDestination() accepts", () => {
  assert.match(loginSource, /safeLoginDestination\(destination, window\.location\.origin\)/);
});
