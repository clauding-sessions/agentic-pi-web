import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { takeCredentials } from "./handoff.ts";

const KEPT = Symbol.for("pi2web.bridge.credentials");
const dir = mkdtempSync(join(tmpdir(), "p2w-handoff-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
const TOKEN = "a".repeat(43);

beforeEach(() => {
  Reflect.deleteProperty(globalThis, KEPT);
});

function handoff(name: string, content: unknown): string {
  const path = join(dir, name);
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content), { mode: 0o600 });
  return path;
}

test("reads the file once, deletes it and the variable, and keeps the result for a reload", () => {
  const path = handoff("ok.json", { v: 1, socket: "/tmp/x/s", token: TOKEN });
  const env: NodeJS.ProcessEnv = { P2W_BRIDGE: path, OTHER: "1" };
  assert.deepEqual(takeCredentials(env), { socket: "/tmp/x/s", token: TOKEN });
  assert.equal(existsSync(path), false);
  assert.deepEqual(env, { OTHER: "1" });
  // pi loads the extension again on /reload: the file is gone, the kept result answers.
  assert.deepEqual(takeCredentials({}), { socket: "/tmp/x/s", token: TOKEN });
});

test("without Pi2Web's handoff the bridge stays off", () => {
  assert.equal(takeCredentials({}), undefined);
  assert.equal(takeCredentials({ P2W_BRIDGE: "relative.json" }), undefined);
  assert.equal(takeCredentials({ P2W_BRIDGE: join(dir, "missing.json") }), undefined);
});

test("a link, a broken file, a wrong version or a malformed secret is refused, and the file still deleted", () => {
  const target = handoff("target.json", { v: 1, socket: "/tmp/x/s", token: TOKEN });
  const link = join(dir, "link.json");
  symlinkSync(target, link);
  assert.equal(takeCredentials({ P2W_BRIDGE: link }), undefined, "never through a link");
  assert.equal(existsSync(target), true);
  const cases = [
    "{not json",
    { v: 2, socket: "/tmp/x/s", token: TOKEN },
    { v: 1, socket: "relative/s", token: TOKEN },
    { v: 1, socket: "/tmp/x/s", token: "short" },
    { v: 1, socket: "/tmp/x/s", token: `${TOKEN} --opt` },
    "x".repeat(5000),
  ];
  for (const [i, content] of cases.entries()) {
    const path = handoff(`bad-${i}.json`, content);
    assert.equal(takeCredentials({ P2W_BRIDGE: path }), undefined, JSON.stringify(content).slice(0, 40));
    assert.equal(existsSync(path), false);
  }
});
