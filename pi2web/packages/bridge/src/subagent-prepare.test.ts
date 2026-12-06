// What a new child takes from its parent (subagent-prepare.ts): input files
// only inside the session folder, UTF-8, within the size the child's model allows.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionApi, ExtensionContext } from "./pi-api.ts";
import { loadInputFiles, prepareSubagent } from "./subagent-prepare.ts";

test("input files: inside the folder, deduplicated, UTF-8, within the limit", (t) => {
  const root = mkdtempSync(join(tmpdir(), "p2w-input-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "work");
  mkdirSync(join(cwd, "sub"), { recursive: true });
  writeFileSync(join(cwd, "sub", "a.txt"), "A");
  writeFileSync(join(cwd, "bin"), Buffer.from([0xff, 0xfe]));
  writeFileSync(join(root, "outside.txt"), "no");
  symlinkSync(join(root, "outside.txt"), join(cwd, "link.txt"));
  const flat = { maxBytes: 512 * 1024 };
  assert.deepEqual(loadInputFiles(cwd, ["sub/a.txt", "./sub/a.txt"], flat), [{ path: "sub/a.txt", content: "A" }]);
  assert.throws(() => loadInputFiles(cwd, ["../outside.txt"], flat), /outside the session cwd/);
  assert.throws(() => loadInputFiles(cwd, ["link.txt"], flat), /outside the session cwd/);
  assert.throws(() => loadInputFiles(cwd, ["sub"], flat), /not a file/);
  assert.throws(() => loadInputFiles(cwd, ["bin"], flat), /not valid UTF-8/);
  assert.throws(() => loadInputFiles(cwd, ["gone.txt"], flat), /does not exist/);
  assert.throws(() => loadInputFiles(cwd, Array.from({ length: 9 }, () => "sub/a.txt"), flat), /at most 8/);
  assert.throws(() => loadInputFiles(cwd, ["sub/a.txt"], { maxBytes: 0, model: "p/small" }), /0-byte total limit for p\/small, about a tenth of its context window/);
});

test("a small model's window sets the limit; the parent's Code mode and context are read only when asked", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "p2w-prepare-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "big.txt"), "x".repeat(500));
  const small = { provider: "p", id: "small", contextWindow: 1000 };
  const ctx = {
    cwd,
    model: undefined,
    modelRegistry: { find: (provider: string, id: string) => (provider === "p" && id === "small" ? small : undefined) },
    sessionManager: { buildSessionContext: () => ({ messages: [{ role: "user", content: "hi" }] }) },
  } as unknown as ExtensionContext;
  const pi = { getActiveTools: () => ["read", "codemode"] } as unknown as ExtensionApi;
  assert.throws(() => prepareSubagent(pi, ctx, { inputFiles: ["big.txt"], model: "p/small:high" }), /400-byte total limit for p\/small/);
  assert.deepEqual(prepareSubagent(pi, ctx, { inputFiles: ["big.txt"], model: "q/unknown" }).files.length, 1);
  assert.deepEqual(prepareSubagent(pi, ctx, { inheritContext: true }), { files: [], context: '[{"role":"user","content":"hi"}]', codemode: true });
  assert.throws(() => prepareSubagent(pi, ctx, { inputFiles: "big.txt" }), /Invalid subagent preparation/);
});
