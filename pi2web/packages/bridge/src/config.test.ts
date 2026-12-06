import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseMcpServers, readKeyOnce, takeBridgeConfig } from "./config.ts";
import { ENV_KEY_FILE, ENV_SANDBOX, ENV_SOCKET } from "./protocol.ts";

const KEY = "ab".repeat(32);

function scratch(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), "p2w-key-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("the key file is read once and deleted", (t) => {
  const file = join(scratch(t), "k");
  writeFileSync(file, `${KEY}\n`, { mode: 0o600 });
  assert.equal(readKeyOnce(file), KEY);
  assert.equal(existsSync(file), false);
  assert.equal(readKeyOnce(file), undefined);
});

test("anything but a small regular file holding a key gives no key, and the name is removed", (t) => {
  const dir = scratch(t);
  const target = join(dir, "target");
  writeFileSync(target, KEY);
  const link = join(dir, "link");
  symlinkSync(target, link);
  assert.equal(readKeyOnce(link), undefined);
  assert.equal(existsSync(link), false);
  // A link is removed, never what it points at.
  assert.equal(readFileSync(target, "utf8"), KEY);

  const short = join(dir, "short");
  writeFileSync(short, "abc");
  assert.equal(readKeyOnce(short), undefined);
  const big = join(dir, "big");
  writeFileSync(big, KEY.repeat(4));
  assert.equal(readKeyOnce(big), undefined);
});

test("the configuration is taken once per process and leaves the environment clean", (t) => {
  const file = join(scratch(t), "k");
  writeFileSync(file, KEY);
  const env: NodeJS.ProcessEnv = { [ENV_SOCKET]: "/tmp/s", [ENV_KEY_FILE]: file, OTHER: "1" };
  assert.deepEqual(takeBridgeConfig(env), { socket: "/tmp/s", key: KEY });
  assert.deepEqual(env, { OTHER: "1" });
  assert.equal(existsSync(file), false);
  // A reloaded extension instance gets the same, though the file is gone.
  assert.deepEqual(takeBridgeConfig({}), { socket: "/tmp/s", key: KEY });
});

test("the host's sandbox requirement comes with the key and leaves the environment", (t) => {
  // takeBridgeConfig keeps its first read for the process, so it runs in a fresh one.
  const file = join(scratch(t), "k");
  writeFileSync(file, KEY);
  const script = `import { takeBridgeConfig } from ${JSON.stringify(new URL("./config.ts", import.meta.url).href)};
    const config = takeBridgeConfig(); console.log(JSON.stringify([config, process.env.${ENV_SANDBOX} ?? null]));`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { PATH: process.env.PATH, [ENV_SOCKET]: "/tmp/s", [ENV_KEY_FILE]: file, [ENV_SANDBOX]: "required" },
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), [{ socket: "/tmp/s", key: KEY, sandboxRequired: true }, null]);
});

test("the chosen MCP servers read as names only; anything else is no server, never every one", () => {
  assert.equal(parseMcpServers(undefined), undefined);
  assert.deepEqual(parseMcpServers('["docs","git-hub","docs"]'), ["docs", "git-hub"]);
  assert.deepEqual(parseMcpServers('["../x", 3]'), []);
  assert.deepEqual(parseMcpServers("not json"), []);
  assert.deepEqual(parseMcpServers('{"a":1}'), []);
});
