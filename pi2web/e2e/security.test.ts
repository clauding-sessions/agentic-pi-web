/* eslint-disable @typescript-eslint/no-explicit-any -- the test reads JSON answers by path */
// T11.1: the bypass attempts of the security review, repeated live against
// the real server (`node src/main.ts` in its own process, over TCP), one
// block per finding (pi2web/docs/threat-model.md). The unit and integration
// tests check the same rules in process; this checks the assembled program.
// Run by `npm run test:slow`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { writeMockAgentDir } from "../packages/pi-rpc/src/testing/mock-llm.ts";
import { skipWithoutPi } from "@pi2web/server/testing";
import { AUTH, JSON_AUTH, MAIN, PASSWORD, baseEnv, basic, freePort, http, machine, running, start, until } from "./security/support.ts";

test("S1, S2: no start on a network address without safe authentication, or with a state folder others can read", { timeout: 120_000 }, async (t) => {
  const m = machine(t);
  const port = String(await freePort());
  const refuses = async (extra: Record<string, string>, message: RegExp) => {
    const result = await start(baseEnv(m, { P2W_PORT: port, P2W_PUBLIC_PORT: "off", ...extra }));
    assert.ok(!("port" in result), "it started");
    assert.equal(result.exitCode, 1, result.output);
    assert.match(result.output, message);
  };
  await refuses({ P2W_HOST: "0.0.0.0", P2W_AUTH: "none" }, /Refusing to listen on 0\.0\.0\.0 without authentication/);
  await refuses({ P2W_HOST: "0.0.0.0", P2W_PASSWORD: "short" }, /at least 12 characters/);
  chmodSync(m.state, 0o750);
  await refuses({ P2W_PASSWORD: PASSWORD }, /state|permission|group|others/i);
  chmodSync(m.state, 0o700);
  // The default: a random access token, also on a network address.
  const server = await running(t, baseEnv(m, { P2W_HOST: "0.0.0.0", P2W_PORT: port, P2W_PUBLIC_PORT: "off" }));
  assert.match(server.output(), /\?token=[A-Za-z0-9_-]{20,}/);
  assert.equal((await http(server.port, { path: "/api/sessions" })).status, 401);
});

test("the running server: authentication, Host, CSRF, headers, files, Git, errors, push, the public listener (S1–S9, S11, S12, W1)", { timeout: 300_000 }, async (t) => {
  const m = machine(t);
  const env = baseEnv(m, { P2W_PORT: String(await freePort()), P2W_PUBLIC_PORT: String(await freePort()), P2W_PASSWORD: PASSWORD });
  let server = await running(t, env);
  const { port } = server;

  // S1, S2: nothing behind the login without it, also not through odd paths.
  for (const path of ["/api/sessions", "/api/sessions/", "//api/sessions", "/api/./sessions", "/api/%2e%2e/api/sessions", "/API/sessions", "/api/sessions%00", "/api/agent/running"]) {
    const answer = await http(port, { path });
    // Refused, or the login page for what is not an API path.
    assert.ok([302, 400, 401, 404].includes(answer.status), `${path}: ${answer.status}`);
    assert.ok(!answer.body.includes("sessions\":["), path);
  }
  // The page redirects to the login; a token in the URL means nothing with a password (and counts as a guess).
  const page = await http(port, { path: "/?token=anything" });
  assert.equal(page.status, 302);
  assert.equal(page.headers["set-cookie"], undefined);
  assert.equal((await http(port, { path: "/api/sessions", headers: { cookie: "p2w_session=v1.1.00000000000000000000000000000000.0000" } })).status, 401);
  await until(async () => (await http(port, { path: "/api/sessions", headers: { authorization: basic("wrong-password-x") } })).status === 401, "the wrong password's 401 after the block");
  // A wrong guess blocks for a moment; then the right password gets through.
  await until(async () => (await http(port, { path: "/api/sessions", headers: AUTH })).status === 200, "the throttle to let the right password through");

  // DNS rebinding: a foreign host name is refused before anything else, even with credentials.
  assert.equal((await http(port, { path: "/api/sessions", headers: { ...AUTH, host: "attacker.example" } })).status, 403);
  assert.equal((await http(port, { path: "/api/sessions", headers: { ...AUTH, host: "127.0.0.1.attacker.example" } })).status, 403);

  // CSRF: a cross-site state change is refused with valid credentials.
  const validate = (headers: Record<string, string>) => http(port, { method: "POST", path: "/api/cwd/validate", headers: { ...JSON_AUTH, ...headers }, body: JSON.stringify({ cwd: m.project }) });
  assert.equal((await validate({ origin: "http://attacker.example" })).status, 403);
  assert.equal((await validate({ "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await validate({ "content-type": "text/plain" })).status, 415);
  assert.equal((await validate({})).status, 200);

  // S4: the page's CSP: scripts, connections and frames from our own origin only.
  const login = await http(port, { path: "/login" });
  const csp = String(login.headers["content-security-policy"] ?? "");
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);
  assert.match(String((await http(port, { path: "/api/sessions", headers: AUTH })).headers["content-security-policy"]), /sandbox/);

  // S3: a project's HTML and SVG never run in our origin.
  const files = (path: string, query: string) => http(port, { path: `/api/files${path}?${query}`, headers: AUTH });
  const html = await files(`${m.project}/page.html`, "type=download");
  assert.equal(html.status, 200);
  assert.doesNotMatch(String(html.headers["content-type"]), /html/);
  assert.match(String(html.headers["content-disposition"]), /^attachment/);
  assert.equal(html.headers["x-content-type-options"], "nosniff");
  const svg = await files(`${m.project}/image.svg`, "type=read");
  assert.match(String(svg.headers["content-security-policy"]), /default-src 'none'/);

  // S7: listing and writing stay in the roots; traversal, encoded slashes and links out are refused.
  assert.equal((await files(m.project, "type=list")).status, 200);
  assert.equal((await files(m.outside, "type=list")).status, 403);
  assert.equal((await files(`${m.project}/link-out`, "type=list")).status, 403);
  for (const path of [`${m.project}/../outside`, `${m.project}/%2e%2e/outside`, `${m.project}%2f..%2foutside`]) {
    const answer = await files(path, "type=list");
    assert.ok([400, 403].includes(answer.status), `${path}: ${answer.status}`);
  }
  const mkdir = (path: string) => http(port, { method: "POST", path: `/api/files${path}?type=mkdir`, headers: JSON_AUTH, body: "{}" });
  assert.ok([400, 403].includes((await mkdir(`${m.project}/link-out/new`)).status));
  assert.ok([400, 403].includes((await mkdir(`${m.project}/.git/hooks2`)).status));
  assert.equal(existsSync(join(m.outside, "new")), false);

  // S5: Git on a hostile repository runs none of its commands.
  const status = await http(port, { path: `/api/git/status?cwd=${encodeURIComponent(m.project)}`, headers: AUTH });
  assert.equal(status.status, 200, status.body);
  assert.ok(JSON.parse(status.body).files.some((f: any) => String(f.filePath).endsWith("a.txt")), status.body);
  const diff = await http(port, { path: `/api/git/diff?cwd=${encodeURIComponent(m.project)}&file=${encodeURIComponent(join(m.project, "a.txt"))}`, headers: AUTH });
  assert.ok([200, 400].includes(diff.status), diff.body);
  for (const [name, marker] of Object.entries(m.markers)) assert.equal(existsSync(marker), false, `${name} ran`);

  // S11: short errors, no stack, no paths, no echo of the input.
  for (const answer of [
    await http(port, { method: "POST", path: "/api/cwd/validate", headers: JSON_AUTH, body: "{not json" }),
    await http(port, { method: "POST", path: "/api/cwd/validate", headers: JSON_AUTH, body: JSON.stringify({ cwd: `${m.outside}/missing/<script>` }) }),
    await http(port, { path: "/api/sessions/..%2f..%2fetc%2fpasswd", headers: AUTH }),
    await files(`${m.project}/missing.txt`, "type=read"),
  ]) {
    assert.ok(answer.status >= 400 && answer.status < 500, `${answer.status} ${answer.body}`);
    assert.ok(answer.body.length < 300, answer.body);
    assert.doesNotMatch(answer.body, /\bat [\w.<>]+ \(|node:internal|ENOENT|<script>|\/home\/|\/tmp\//);
  }

  // S12: push only to known push services, over https.
  const subscribe = (endpoint: string) =>
    http(port, {
      method: "POST",
      path: "/api/push/subscribe",
      headers: JSON_AUTH,
      body: JSON.stringify({ subscription: { endpoint, keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" } } }),
    });
  for (const endpoint of ["https://attacker.example/push", "http://fcm.googleapis.com/fcm/send/x", "https://user:pw@fcm.googleapis.com/fcm/send/x", "https://fcm.googleapis.com:8443/fcm/send/x", "https://127.0.0.1/push"]) {
    const answer = await subscribe(endpoint);
    assert.equal(answer.status, 400, `${endpoint}: ${answer.body}`);
  }
  const accepted = await subscribe("https://fcm.googleapis.com/fcm/send/abc");
  assert.equal(accepted.status, 200, accepted.body);

  // W1: the public listener serves only public routes: no admin API, no page, no login, credentials or not.
  for (const path of ["/api/sessions", "/", "/login", "/api/web-auth", "/api/workflows"]) {
    const answer = await http(server.publicPort, { path, headers: AUTH });
    assert.equal(answer.status, 404, `${path} on the public port`);
  }

  // S6, S9: the session cookie is signed with the server's own key; rotating it logs everyone out.
  const loggedIn = await http(port, { method: "POST", path: "/api/web-auth", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(loggedIn.status, 200, loggedIn.body);
  const cookie = String(loggedIn.headers["set-cookie"]).split(";")[0]!;
  assert.match(String(loggedIn.headers["set-cookie"]), /HttpOnly/i);
  assert.match(String(loggedIn.headers["set-cookie"]), /SameSite=(Strict|Lax)/i);
  assert.ok(!cookie.includes(PASSWORD));
  assert.equal((await http(port, { path: "/api/sessions", headers: { cookie } })).status, 200);
  await server.stop();
  const rotated = spawnSync(process.execPath, [MAIN, "rotate-secrets"], { env, encoding: "utf8" });
  assert.equal(rotated.status, 0, rotated.stderr);
  server = await running(t, env);
  assert.equal((await http(server.port, { path: "/api/sessions", headers: { cookie } })).status, 401, "the old cookie after the rotation");

  // S1: guessing is throttled; while blocked even the right password is refused.
  let blocked = 0;
  for (let i = 0; i < 12 && blocked === 0; i++) {
    const answer = await http(server.port, { path: "/api/sessions", headers: { authorization: basic(`guess-${i}-xxxxxxxx`) } });
    if (answer.status === 429) blocked = i;
  }
  assert.ok(blocked > 0, "no throttle");
  assert.equal((await http(server.port, { path: "/api/sessions", headers: AUTH })).status, 429);
});

test("S6, S13: pi runs in a child process whose environment holds no server secret", { skip: skipWithoutPi, timeout: 120_000 }, async (t) => {
  const m = machine(t);
  writeMockAgentDir(join(m.home, ".pi", "agent"), "http://127.0.0.1:9/v1");
  const env = baseEnv(m, {
    P2W_PORT: String(await freePort()),
    P2W_PUBLIC_PORT: "off",
    P2W_PASSWORD: PASSWORD,
    // What an operator might have in the server's environment: none of it is pi's business.
    P2W_ENCRYPTION_KEY: "e".repeat(64),
    PI_WEB_PASSWORD: "legacy-secret-value",
  });
  const server = await running(t, env);
  const created = await http(server.port, { method: "POST", path: "/api/agent/new", headers: JSON_AUTH, body: JSON.stringify({ cwd: m.project, type: "ensure_session" }) });
  assert.equal(created.status, 200, created.body);

  // The server's children that are pi: their environment, as the kernel has it.
  const children = (pid: number): number[] =>
    readdirSync("/proc").filter((name) => /^\d+$/.test(name)).map(Number).filter((child) => {
      try {
        return Number(readFileSync(`/proc/${child}/stat`, "utf8").split(") ")[1]!.split(" ")[1]) === pid;
      } catch {
        return false;
      }
    });
  // pi names its process "pi" (process.title); every child of the server is checked.
  const pis = children(server.child.pid!);
  assert.ok(pis.some((pid) => readFileSync(`/proc/${pid}/cmdline`, "utf8").startsWith("pi")), "a pi process");
  const secrets = readdirSync(m.state).filter((name) => /secret|key/i.test(name)).map((name) => readFileSync(join(m.state, name), "utf8").trim()).filter((value) => value.length >= 16);
  for (const pid of pis) {
    const environ = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
    assert.deepEqual(environ.filter((entry) => /^(P2W_|PI_WEB_)/.test(entry) && !entry.startsWith("P2W_BRIDGE")), [], "no server variables");
    for (const value of [PASSWORD, "e".repeat(64), "legacy-secret-value", ...secrets]) {
      assert.ok(!environ.some((entry) => entry.includes(value)), "a secret reached pi");
    }
  }
});
