// pi 1.7's `pi auth login` output, as recorded in a terminal (script), read
// into the page's events.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LoginOutput, terminalAnswer, type LoginEvent } from "./login-output.ts";

/** Each chunk after the output paused (`gapMs` beyond the 10 ms pause); 0 sends them as one burst. */
async function read(chunks: string[], answer?: (output: LoginOutput, events: LoginEvent[]) => void, gapMs = 30): Promise<LoginEvent[]> {
  const events: LoginEvent[] = [];
  const output = new LoginOutput((event) => events.push(event), 10);
  for (const chunk of chunks) {
    output.push(chunk);
    if (gapMs) await new Promise((resolve) => setTimeout(resolve, gapMs));
    answer?.(output, events);
  }
  output.end();
  return events;
}

test("an account sign-in: the URL with its instructions, then the question for the pasted address", async () => {
  const events = await read([
    "Open this URL to sign in:\r\n  https://claude.ai/oauth/authorize?code=true&state=abc\r\n",
    "Complete login in your browser. If the browser is on another machine, paste the final redirect URL here.\r\n",
    'To use "Copy code login (headless)" instead, run "pi auth login anthropic --no-browser"\r\n',
    "Complete login in your browser, or paste the authorization code / redirect URL here: (http://localhost:53692/callback): ",
  ], undefined, 0);
  assert.deepEqual(events, [
    {
      type: "auth",
      url: "https://claude.ai/oauth/authorize?code=true&state=abc",
      instructions: "Complete login in your browser. If the browser is on another machine, paste the final redirect URL here.",
    },
    { type: "prompt", message: "Complete login in your browser, or paste the authorization code / redirect URL here:", placeholder: "http://localhost:53692/callback", afterAuth: true },
  ]);
});

test("an URL shown on a pause still marks the next question as the one for the pasted code", async () => {
  const events = await read(["Open this URL to sign in:\r\n  https://example.com/auth\r\n", "Later words\r\n", "Paste the code: "]);
  assert.deepEqual(events, [
    { type: "auth", url: "https://example.com/auth", instructions: null },
    { type: "progress", message: "Later words" },
    { type: "prompt", message: "Paste the code", placeholder: null, afterAuth: true },
  ]);
});

test("an API key: pi's hidden question, then the saved line", async () => {
  const events = await read(["Enter OpenAI API key: ", "\r\n", "Saved API key for OpenAI. Credentials saved to /home/u/.pi/agent/auth.json\r\n"]);
  assert.deepEqual(events, [{ type: "prompt", message: "Enter OpenAI API key", placeholder: null, afterAuth: false }, { type: "saved" }]);
});

test("a device code and the wait after it", async () => {
  const events = await read(["Open https://github.com/login/device and enter code: ABCD-1234\r\nWaiting for authentication...\r\n", "Logged in to GitHub Copilot. Credentials saved to /x/auth.json\r\n"]);
  assert.deepEqual(events, [
    { type: "device_code", verificationUri: "https://github.com/login/device", userCode: "ABCD-1234" },
    { type: "progress", message: "Waiting for authentication..." },
    { type: "saved" },
  ]);
});

test("numbered choices become a selection; the echoed answer is not shown again", async () => {
  let answered = false;
  const events = await read(
    ["Choose how to sign in\r\n  1. API key\r\n  2. Bearer token - for proxies\r\nSelect 1-2: ", "2\r\n", "Enter token: "],
    (output, seen) => {
      if (!answered && seen.some((e) => e.type === "select")) {
        answered = true;
        output.answered("2");
      }
    },
  );
  assert.deepEqual(events, [
    { type: "select", message: "Choose how to sign in", options: [{ id: "1", label: "API key" }, { id: "2", label: "Bearer token - for proxies" }] },
    { type: "prompt", message: "Enter token", placeholder: null, afterAuth: false },
  ]);
});

test("terminal escapes and control characters are dropped; a question is shown only once the output pauses", async () => {
  const events: LoginEvent[] = [];
  const output = new LoginOutput((event) => events.push(event), 20);
  output.push("\x1b[1mWorking\x1b[0m\r\n\x1b]8;;https://x\x07Enter ");
  output.push("code\x07: ");
  assert.deepEqual(events, []);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(events, [
    { type: "progress", message: "Working" },
    { type: "prompt", message: "Enter code", placeholder: null, afterAuth: false },
  ]);
});

test("failure and cancel lines stay plain progress; the flow reads its end from them", async () => {
  const events = await read(["Failed to log in to Anthropic: invalid_grant\r\n"]);
  assert.deepEqual(events, [{ type: "progress", message: "Failed to log in to Anthropic: invalid_grant" }]);
});

test("an answer is one line without control characters", () => {
  assert.equal(terminalAnswer("  https://localhost/callback?code=1 "), "https://localhost/callback?code=1");
  assert.equal(terminalAnswer("a\rb"), undefined);
  assert.equal(terminalAnswer("a\nb"), undefined);
  assert.equal(terminalAnswer("\u0003"), undefined);
  assert.equal(terminalAnswer("   "), undefined);
  assert.equal(terminalAnswer("x".repeat(5_000)), undefined);
});
