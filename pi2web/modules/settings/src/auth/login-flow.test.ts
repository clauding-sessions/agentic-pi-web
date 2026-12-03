// The flow against a stand-in pi (a shell script) in a real terminal; the
// integration test runs the real pi.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { spawnPiInTerminal } from "@pi2web/server";
import { loginWithApiKey } from "./api-key-login.ts";
import { answerLogin, LoginFlow, type LoginStreamEvent } from "./login-flow.ts";

const dir = mkdtempSync(join(tmpdir(), "p2w-login-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

// The terminal does not echo (script -E never); pi ends every answered question with a line break, so `ask` does too.
function fakePi(name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\nask() { read -r "$1"; echo; }\n${body}\n`);
  chmodSync(path, 0o700);
  return path;
}

const OAUTH = fakePi(
  "oauth",
  `[ "$1 $2 $3" = "auth login corp" ] || exit 9
command -v xdg-open | grep -q p2w-noopen || exit 8
printf 'Open this URL to sign in:\\n  https://login.corp.test/a?state=1\\nPaste the address here.\\n'
sleep 0.4
printf 'Paste the code (http://localhost:1/cb): '
ask code
[ "$code" = "the-code" ] || { echo "Failed to log in to Corp: bad code $code"; exit 1; }
echo "Logged in to Corp. Credentials saved to /x/auth.json"`,
);

function start(piPath: string, onEvent: (event: LoginStreamEvent, events: LoginStreamEvent[]) => void, extra: { apiKey?: boolean; timeoutMs?: number } = {}) {
  const events: LoginStreamEvent[] = [];
  // Resolves with the saved flag once the flow reported its end (after onExit).
  let saved = false;
  let ended: (saved: boolean) => void = () => {};
  const exit = new Promise<boolean>((resolve) => (ended = resolve));
  const flow = LoginFlow.begin({
    provider: "corp",
    apiKey: extra.apiKey ?? false,
    path: process.env.PATH ?? "",
    timeoutMs: extra.timeoutMs ?? 20_000,
    idleMs: 100,
    spawn: (args, options) => spawnPiInTerminal(piPath, { PATH: process.env.PATH, ...options.env }, args, options.cwd),
    onEvent: (event) => {
      events.push(event);
      onEvent(event, events);
      if (["success", "error", "cancelled"].includes(event.type)) setTimeout(() => ended(saved), 50);
    },
    onExit: (stored) => {
      saved = stored;
    },
  });
  return { events, flow, exit };
}

const strip = (events: LoginStreamEvent[]) => events.map((e) => ("token" in e ? { ...e, token: "T" } : e));

test("an account sign-in: the URL, then the paste prompt with the same token, the answer typed once pi asks", async () => {
  const { events, exit } = start(OAUTH, (event) => {
    if (event.type === "prompt_request") {
      assert.equal(answerLogin("other", event.token, "the-code"), "unknown");
      assert.equal(answerLogin("corp", event.token, "a\nb"), "invalid");
      assert.equal(answerLogin("corp", event.token, "the-code"), "ok");
      assert.equal(answerLogin("corp", event.token, "the-code"), "unknown");
    }
  });
  assert.equal(await exit, true);
  assert.deepEqual(strip(events), [
    { type: "auth", url: "https://login.corp.test/a?state=1", instructions: "Paste the address here.", token: "T" },
    { type: "prompt_request", message: "Paste the code", placeholder: "http://localhost:1/cb", token: "T" },
    { type: "success" },
  ]);
  assert.equal(events[0]?.type === "auth" && events[1]?.type === "prompt_request" && events[0].token === events[1].token, true);
});

test("an answer to the URL before pi asks waits for the prompt and skips it", async () => {
  const { events, exit } = start(OAUTH, (event) => {
    if (event.type === "auth") assert.equal(answerLogin("corp", event.token, "the-code"), "ok");
  });
  assert.equal(await exit, true);
  assert.deepEqual(strip(events).map((e) => e.type), ["auth", "success"]);
});

test("pi's failure is the error; cancelling stops pi with Ctrl+C", async () => {
  const failing = start(OAUTH, (event) => {
    if (event.type === "prompt_request") answerLogin("corp", event.token, "wrong");
  });
  assert.equal(await failing.exit, false);
  assert.deepEqual(failing.events.at(-1), { type: "error", message: "bad code wrong" });

  const waiting = fakePi("wait", "printf 'Code: '\nask code\necho never");
  const cancelled = start(waiting, () => {});
  const flow = await cancelled.flow;
  await new Promise((resolve) => setTimeout(resolve, 300));
  flow.cancel();
  assert.equal(await cancelled.exit, false);
  assert.deepEqual(cancelled.events.map((e) => e.type), ["prompt_request", "cancelled"]);

  const timedOut = start(waiting, () => {}, { timeoutMs: 400 });
  assert.equal(await timedOut.exit, false);
  assert.deepEqual(timedOut.events.at(-1), { type: "error", message: "The sign-in timed out." });
});

test("the API key form answers pi's key-type choice, URL and key; more questions fail", async () => {
  const keyPi = fakePi(
    "key",
    `[ "$4" = "--api-key" ] || exit 9
printf 'How do you sign in?\\n  1. Account\\n  2. API key - from the console\\nSelect 1-2: '
ask n
printf 'Server URL (http://127.0.0.1:8080): '
ask url
printf 'Enter Corp API key: '
ask key
[ "$n $url $key" = "2 http://h:1 sk-1" ] || { echo "Failed to log in to Corp: got $n $url $key"; exit 1; }
echo "Saved API key for Corp. Credentials saved to /x/auth.json"
sleep 0.3
echo "The Corp model catalog could not be refreshed; pi retries on next start."`,
  );
  const base = { provider: "corp", path: process.env.PATH ?? "", timeoutMs: 20_000, spawn: (args: readonly string[], options: { cwd: string; env: Record<string, string> }) => spawnPiInTerminal(keyPi, { PATH: process.env.PATH, ...options.env }, args, options.cwd) };
  assert.deepEqual(await loginWithApiKey({ ...base, apiKey: "sk-1", serverUrl: "http://h:1" }), { ok: true });
  // Without a server URL the key goes to the URL question, and the key question is one too many.
  assert.deepEqual(await loginWithApiKey({ ...base, apiKey: "sk-1" }), { ok: false, message: "This provider asks for more than an API key; sign in with its account instead." });
  const oauthOnly = { ...base, spawn: (args: readonly string[], options: { cwd: string; env: Record<string, string> }) => spawnPiInTerminal(OAUTH, { PATH: process.env.PATH, ...options.env }, ["auth", "login", "corp"], options.cwd) };
  assert.deepEqual(await loginWithApiKey({ ...oauthOnly, apiKey: "sk-1" }), { ok: false, message: "This provider asks for more than an API key; sign in with its account instead." });
});
