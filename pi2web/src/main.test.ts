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
  const p = run({ P2W_PORT: "0", P2W_PUBLIC_PORT: "0" });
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

/** Starts Pi2Web and reads its two addresses from the startup lines. */
async function started(p: ReturnType<typeof run>): Promise<{ admin: URL; token: string; publicBase: URL }> {
  const [url, publicUrl] = await new Promise<[string, string]>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no URLs: ${p.out()} ${p.err()}`)), 15_000);
    p.child.stdout.on("data", () => {
      const open = /Open: (http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+)/.exec(p.out())?.[1];
      const pub = /Public routes \(webhooks, forms, chats\): (http:\/\/127\.0\.0\.1:\d+)/.exec(p.out())?.[1];
      if (open && pub) {
        clearTimeout(timer);
        resolve([open, pub]);
      }
    });
  });
  const admin = new URL(url);
  return { admin: new URL("/", admin), token: admin.searchParams.get("token") ?? "", publicBase: new URL(publicUrl) };
}

test("W1: the public port serves webhooks and nothing of the admin UI, even with the admin's cookie", async (t) => {
  const p = run({ P2W_PORT: "0", P2W_PUBLIC_PORT: "0", P2W_STATE_DIR: mkdtempSync(join(tmpdir(), "p2w-state-")) });
  t.after(() => p.child.kill("SIGKILL"));
  const { admin, token, publicBase } = await started(p);
  assert.notEqual(admin.port, publicBase.port);
  const login = await fetch(new URL(`/?token=${token}`, admin), { redirect: "manual" });
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  const basic = `Basic ${Buffer.from(`pi2web:${token}`).toString("base64")}`;
  const json = { "content-type": "application/json", cookie };

  // An active workflow with a webhook, created through the admin API.
  const workflow = {
    name: "Hook",
    nodes: [
      { id: "w", name: "Webhook", type: "pi.webhook", typeVersion: 1, position: [0, 0], parameters: { path: "hello", httpMethod: "POST" } },
      { id: "s", name: "Set", type: "core.set", typeVersion: 1, position: [200, 0], parameters: {} },
    ],
    connections: { Webhook: { main: [[{ node: "Set", type: "main", index: 0 }]] } },
  };
  const created = await fetch(new URL("/api/workflows", admin), { method: "POST", headers: json, body: JSON.stringify({ workflow }) });
  assert.equal(created.status, 201, await created.clone().text());
  const { workflow: saved } = (await created.json()) as { workflow: { id: string } };
  const activated = await fetch(new URL(`/api/workflows/${saved.id}/activate`, admin), { method: "POST", headers: json, body: JSON.stringify({ active: true }) });
  assert.equal(activated.status, 200, await activated.clone().text());
  const { activation } = (await activated.json()) as { activation: { webhookUrls?: string[] } };
  // The editor shows the public listener's address, not the admin one.
  assert.deepEqual(activation.webhookUrls, [`${publicBase.origin}/webhook/hello`]);

  // The webhook answers on the public port only.
  const hook = await fetch(new URL("/webhook/hello", publicBase), { method: "POST", headers: { "content-type": "application/json", cookie }, body: "{}" });
  assert.equal(hook.status, 200, await hook.clone().text());
  const onAdmin = await fetch(new URL("/webhook/hello", admin), { method: "POST", headers: { "content-type": "application/json" }, body: "{}", redirect: "manual" });
  assert.notEqual(onAdmin.status, 200);

  // The admin API over the public port: not there, whatever the caller brings.
  for (const path of ["/api/workflows", `/api/workflows/${saved.id}`, "/api/status", "/api/agent/debug", "/api/workflows/health", "/api/web-auth", "/", "/login"]) {
    for (const headers of [{}, { cookie }, { authorization: basic }] as Record<string, string>[]) {
      const res = await fetch(new URL(path, publicBase), { headers, redirect: "manual" });
      assert.equal(res.status, 404, `${path} ${Object.keys(headers).join(",")}`);
    }
  }
  const tokenLogin = await fetch(new URL(`/?token=${token}`, publicBase), { redirect: "manual" });
  assert.equal(tokenLogin.status, 404);
  assert.equal(tokenLogin.headers.get("set-cookie"), null);
  const deleted = await fetch(new URL(`/api/workflows/${saved.id}`, publicBase), { method: "DELETE", headers: { cookie } });
  assert.equal(deleted.status, 404);
  assert.equal((await fetch(new URL(`/api/workflows/${saved.id}`, admin), { headers: { cookie } })).status, 200);

  p.child.kill("SIGTERM");
  assert.equal(await p.exited, 0);
});

test("a public port in use stops the start with a clear message", async () => {
  const { createServer } = await import("node:net");
  const blocker = createServer();
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const port = (blocker.address() as { port: number }).port;
  const p = run({ P2W_PORT: "0", P2W_PUBLIC_PORT: String(port) });
  assert.equal(await p.exited, 1);
  assert.match(p.err(), new RegExp(`public listener cannot use 127\\.0\\.0\\.1:${port}`));
  blocker.close();
});
