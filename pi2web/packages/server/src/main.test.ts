import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const MAIN = new URL("./main.ts", import.meta.url).pathname;

function run(env: Record<string, string>) {
  const child = spawn(process.execPath, [MAIN], {
    env: { PATH: "/nonexistent", HOME: mkdtempSync(join(tmpdir(), "p2w-home-")), ...env },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
  return { child, exited, out: () => stdout, err: () => stderr };
}

test("starts on loopback with a token URL, and warns when pi is missing", async () => {
  const p = run({ P2W_PORT: "0" });
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no URL: ${p.err()}`)), 10_000);
    p.child.stdout.on("data", () => {
      const match = /Open: (http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+)/.exec(p.out());
      if (match?.[1]) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
  });
  assert.match(p.err(), /pi was not found/);
  const base = new URL(url);
  const health = await fetch(new URL("/api/health", base));
  assert.equal(health.status, 200);
  const status = await fetch(new URL("/api/status", base));
  assert.equal(status.status, 401);
  const login = await fetch(url, { redirect: "manual" });
  assert.equal(login.status, 303);
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  const authed = await fetch(new URL("/api/status", base), { headers: { cookie } });
  assert.equal(authed.status, 200);
  const { pi } = (await authed.json()) as { pi: { ok: boolean; message?: string } };
  assert.equal(pi.ok, false);
  assert.match(pi.message ?? "", /pi was not found/);
  p.child.kill("SIGTERM");
  assert.equal(await p.exited, 0);
});

test("refuses to start on a network address without authentication", async () => {
  const p = run({ P2W_HOST: "0.0.0.0", P2W_AUTH: "none", P2W_PORT: "0" });
  assert.equal(await p.exited, 1);
  assert.match(p.err(), /Refusing to listen on 0\.0\.0\.0 without authentication/);
});
