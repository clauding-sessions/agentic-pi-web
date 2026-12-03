import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isTerminalAnswer, LoginFlow, LoginFlows, type LoginSpawn, type TokenStep } from "./login-flow.ts";
import { LoginOutput, type LoginStep } from "./login-output.ts";

const FAKE = new URL("./testing/fake-login.ts", import.meta.url).pathname;

function parse(chunks: (string | "IDLE")[]): { steps: LoginStep[]; output: LoginOutput } {
  const steps: LoginStep[] = [];
  const output = new LoginOutput((step) => steps.push(step));
  for (const chunk of chunks) {
    if (chunk === "IDLE") output.idle();
    else output.push(chunk);
  }
  return { steps, output };
}

test("pi's account sign-in: the URL with its instructions, then the paste question tied to it", () => {
  const { steps, output } = parse([
    "Open this URL to sign in:\r\n  https://claude.ai/oauth/authorize?code=true&state=x\r\n",
    "Complete login in your browser. If the browser is on another machine, paste the final redirect URL here.\r\n",
    'To use "Copy code login (headless)" instead, run "pi auth login anthropic --no-browser"\r\n',
    "Complete login in your browser, or paste the authorization code / redirect URL here: (http://localhost:53692/callback): ",
    "IDLE",
  ]);
  assert.deepEqual(steps, [
    { type: "auth", url: "https://claude.ai/oauth/authorize?code=true&state=x", instructions: "Complete login in your browser. If the browser is on another machine, paste the final redirect URL here." },
    { type: "prompt", message: "Complete login in your browser, or paste the authorization code / redirect URL here:", placeholder: "http://localhost:53692/callback", afterAuth: true },
  ]);
  output.answered();
  output.push("code#state\r\r\nLogged in to Anthropic. Credentials saved to /h/auth.json\r\n");
  assert.deepEqual(output.outcome(0), { type: "success" });
  assert.equal(steps.length, 2, "the echo and the saved line are no steps");
});

test("a question's last parenthesis is its placeholder; a choice lists its options; a device code", () => {
  const { steps } = parse([
    "\x1b[1G\x1b[0JGitHub Enterprise URL/domain (blank for github.com) (company.ghe.com): \x1b[72G",
    "IDLE",
    "Select Amazon Bedrock authentication method:\r\n  1. Bearer token\r\n  2. AWS profile - from ~/.aws\r\nSelect 1-2: ",
    "IDLE",
    "Open https://github.com/login/device and enter code: AB12-CD34\r\nWaiting for authentication...\r\n",
    "Enter OpenAI API key: ",
    "IDLE",
  ]);
  assert.deepEqual(steps, [
    { type: "prompt", message: "GitHub Enterprise URL/domain (blank for github.com)", placeholder: "company.ghe.com", afterAuth: false },
    { type: "select", message: "Select Amazon Bedrock authentication method:", options: [{ id: "1", label: "Bearer token" }, { id: "2", label: "AWS profile - from ~/.aws" }] },
    { type: "device_code", verificationUri: "https://github.com/login/device", userCode: "AB12-CD34" },
    { type: "prompt", message: "Enter OpenAI API key", placeholder: null, afterAuth: false },
  ]);
});

test("other lines are progress, held while they could title a choice; a URL without a question shows when output pauses", () => {
  const { steps } = parse([
    "Listening for OpenRouter OAuth callback on http://127.0.0.1:1/cb\r\n",
    "IDLE",
    "Open this URL to sign in:\r\n  https://openrouter.ai/auth?x=1\r\n",
    "IDLE",
  ]);
  assert.deepEqual(steps, [
    { type: "progress", message: "Listening for OpenRouter OAuth callback on http://127.0.0.1:1/cb" },
    { type: "auth", url: "https://openrouter.ai/auth?x=1", instructions: null },
  ]);
});

test("only http(s) addresses become links", () => {
  const { steps } = parse(["Open this URL to sign in:\r\n  javascript:alert(1)\r\nOpen javascript:alert(1) and enter code: X\r\n", "IDLE"]);
  assert.equal(steps.some((s) => s.type === "auth" || s.type === "device_code"), false);
});

test("how a login ends: pi's reason, a cancel, an unknown provider, nothing said", () => {
  assert.deepEqual(parse(["Failed to log in to X: fetch failed\r\n"]).output.outcome(1), { type: "error", message: "fetch failed" });
  assert.deepEqual(parse(["Login cancelled.\r\n"]).output.outcome(1), { type: "cancelled" });
  assert.deepEqual(parse(['Unknown provider "llama.cpp".\r\nProviders: a, b\r\n']).output.outcome(1), { type: "error", message: "pi does not know this provider", unknownProvider: true });
  assert.deepEqual(parse(["OpenAI Codex has no API key login. Omit --api-key to sign in.\r\n"]).output.outcome(1), { type: "error", message: "OpenAI Codex has no API key login. Omit --api-key to sign in." });
  assert.deepEqual(parse(["something\r\n"]).output.outcome(1), { type: "error", message: "pi could not finish the login" });
});

test("an answer is one line without control characters", () => {
  assert.equal(isTerminalAnswer("https://x/cb?code=1&state=2"), true);
  assert.equal(isTerminalAnswer("a\rb"), false);
  assert.equal(isTerminalAnswer("\x03"), false);
  assert.equal(isTerminalAnswer("x".repeat(4001)), false);
});

function fakeLogin(t: { after(fn: () => unknown): void }) {
  const dir = mkdtempSync(join(tmpdir(), "p2w-login-test-"));
  const log = join(dir, "answers");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const spawnFake: LoginSpawn = (args, options) =>
    spawn(process.execPath, [FAKE, ...args], { cwd: options.cwd, env: { ...options.env, FAKE_LOGIN_LOG: log }, stdio: ["pipe", "pipe", "pipe"], detached: true });
  const answers = () => readFileSync(log, "utf8").split("\n").slice(0, -1);
  return { spawnFake, answers };
}

function run(spawnFake: LoginSpawn, provider: string, apiKey = false, onStep: (step: TokenStep, flow: LoginFlow) => void = () => {}, timeoutMs = 10_000) {
  const steps: TokenStep[] = [];
  const flow: LoginFlow = LoginFlow.start({ provider, apiKey, spawn: spawnFake, path: process.env.PATH ?? "", timeoutMs, onStep: (step) => {
    steps.push(step);
    queueMicrotask(() => onStep(step, flow));
  } });
  return { flow, steps };
}

test("an account sign-in: the pasted code goes with the URL's token to pi's question", async (t) => {
  const { spawnFake, answers } = fakeLogin(t);
  const { flow, steps } = run(spawnFake, "oauthprov", false, (step, f) => {
    if (step.type !== "auth") return;
    assert.equal(f.answer("oauthprov-guess", "good-code"), false, "only the current token");
    assert.equal(f.answer(step.token!, "good-code"), true);
  });
  assert.deepEqual(await flow.done, { type: "success" });
  assert.deepEqual(steps.map((s) => s.type), ["auth"]);
  assert.match(steps[0]!.token ?? "", /^oauthprov-[0-9a-f-]{36}$/);
  assert.deepEqual(answers(), ["good-code"]);
});

test("pi's refusal of a code is the login's error", async (t) => {
  const { spawnFake } = fakeLogin(t);
  const { flow } = run(spawnFake, "oauthprov", false, (step, f) => {
    if (step.token) f.answer(step.token, "bad-code");
  });
  assert.deepEqual(await flow.done, { type: "error", message: "Invalid authorization code" });
});

test("a question, then a device code; a choice, then a secret", async (t) => {
  const { spawnFake, answers } = fakeLogin(t);
  const device = run(spawnFake, "device", false, (step, f) => {
    if (step.type === "prompt") f.answer(step.token!, "");
  });
  assert.deepEqual(await device.flow.done, { type: "success" });
  assert.deepEqual(device.steps.map((s) => s.type), ["prompt", "device_code"]);
  assert.deepEqual(device.steps[1], { type: "device_code", verificationUri: "https://github.com/login/device", userCode: "AB12-CD34" });

  const choice = run(spawnFake, "choice", true, (step, f) => {
    if (step.type === "select") f.answer(step.token!, "1");
    if (step.type === "prompt") f.answer(step.token!, "tok-123");
  });
  assert.deepEqual(await choice.flow.done, { type: "success" });
  assert.deepEqual(choice.steps.map((s) => s.type), ["select", "prompt"]);
  assert.deepEqual(answers(), ["", "1", "tok-123"]);
});

test("cancel stops pi's process group; a timeout ends the login with a reason", async (t) => {
  const { spawnFake } = fakeLogin(t);
  const cancelled = run(spawnFake, "hang", false, (step, f) => {
    if (step.type === "auth") f.cancel();
  });
  assert.deepEqual(await cancelled.flow.done, { type: "cancelled" });
  const slow = run(spawnFake, "hang", false, () => {}, 500);
  assert.deepEqual(await slow.flow.done, { type: "error", message: "The login took too long" });
});

test("one login per provider: a second one cancels the first", async (t) => {
  const { spawnFake } = fakeLogin(t);
  const flows = new LoginFlows();
  const start = (provider: string) => flows.start({ provider, apiKey: false, spawn: spawnFake, path: process.env.PATH ?? "", timeoutMs: 10_000, onStep: () => {} })!;
  const first = start("hang");
  const second = start("hang");
  assert.deepEqual(await first.done, { type: "cancelled" });
  flows.cancelAll();
  assert.deepEqual(await second.done, { type: "cancelled" });
});
