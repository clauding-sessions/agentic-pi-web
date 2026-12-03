// The terminal text is what pi 1.7.0 wrote in a real `script` terminal
// (TERM=dumb), the URLs shortened.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LoginOutput, type LoginEvent } from "./login-output.ts";

function run(chunks: (string | "idle")[]): LoginEvent[] {
  const output = new LoginOutput();
  return chunks.flatMap((chunk) => (chunk === "idle" ? output.idle() : output.push(chunk)));
}

test("an account sign-in: the URL with its instructions once, then the paste prompt", () => {
  const url = "https://claude.ai/oauth/authorize?code=true&state=abc";
  assert.deepEqual(
    run([
      "Open this URL to sign in:\r\n",
      `  ${url}\r\nComplete login in your browser. If the browser is on another machine, paste the final redirect URL here.\r\n`,
      'To use "Copy code login (headless)" instead, run "pi auth login anthropic --no-browser"\r\n',
      "Complete login in your browser, or paste the authorization code / redirect URL here: (http://localhost:53692/callback): ",
      "idle",
      "idle",
      "\r\r\n",
      "Login cancelled.\r\n",
    ]),
    [
      { type: "auth", url, instructions: "Complete login in your browser. If the browser is on another machine, paste the final redirect URL here." },
      { type: "prompt", message: "Complete login in your browser, or paste the authorization code / redirect URL here:", placeholder: "http://localhost:53692/callback" },
      { type: "cancelled" },
    ],
  );
});

test("the answered prompt's line is not news, the result is", () => {
  assert.deepEqual(
    run([
      "\x1b[1G\x1b[0JComplete login in your browser, or paste the final redirect URL here: (http://127.0.0.1:1455/auth/callback): \x1b[121G",
      "idle",
      "http://127.0.0.1:1455/auth/callback?code=secret\r\n",
      "Logged in to ChatGPT Plus/Pro (Codex). Credentials saved to /home/u/.pi/agent/auth.json\r\n",
    ]),
    [
      { type: "prompt", message: "Complete login in your browser, or paste the final redirect URL here:", placeholder: "http://127.0.0.1:1455/auth/callback" },
      { type: "saved" },
    ],
  );
});

test("an API key login: a hidden prompt without placeholder, then saved and the catalog note", () => {
  assert.deepEqual(
    run([
      "Enter OpenAI API key: ",
      "idle",
      "\r\n",
      "Saved API key for OpenAI. Credentials saved to /tmp/cap/auth.json\r\nThe OpenAI model catalog could not be refreshed; pi retries on next start.\r\n",
    ]),
    [
      { type: "prompt", message: "Enter OpenAI API key", placeholder: null },
      { type: "saved" },
      { type: "progress", message: "The OpenAI model catalog could not be refreshed; pi retries on next start." },
    ],
  );
});

test("a selection lists its options; a wrong answer asks again", () => {
  assert.deepEqual(
    run(["Choose how to sign in\r\n  1. API key\r\n  2. Bearer token - from the console\r\nSelect 1-2: ", "idle", "9\r\nEnter a number from 1 to 2.\r\nSelect 1-2: ", "idle"]),
    [
      { type: "progress", message: "Choose how to sign in" },
      ...Array.from({ length: 2 }, () => ({
        type: "select" as const,
        message: "Choose how to sign in",
        options: [
          { id: "1", label: "API key" },
          { id: "2", label: "Bearer token - from the console" },
        ],
      })),
    ],
  );
});

test("a device code, a text prompt, failures and pi's refusals", () => {
  assert.deepEqual(
    run([
      "GitHub Enterprise URL/domain (blank for github.com) (company.ghe.com): ",
      "idle",
      "\r\r\n",
      "Open https://github.com/login/device and enter code: AB12-CD34\r\nWaiting for authentication...\r\n",
      "Failed to log in to GitHub Copilot: 415 Unsupported Media Type\r\n",
    ]),
    [
      { type: "prompt", message: "GitHub Enterprise URL/domain (blank for github.com)", placeholder: "company.ghe.com" },
      { type: "device_code", verificationUri: "https://github.com/login/device", userCode: "AB12-CD34" },
      { type: "progress", message: "Waiting for authentication..." },
      { type: "failed", message: "415 Unsupported Media Type" },
    ],
  );
  assert.deepEqual(run(['Unknown provider "nope".\r\nProviders: anthropic, openai\r\n']), [{ type: "failed", message: 'Unknown provider "nope".' }]);
  assert.deepEqual(run(["Usage: pi auth login <provider> [--api-key] [--no-browser]\r\n"]), [{ type: "failed", message: "Usage: pi auth login <provider> [--api-key] [--no-browser]" }]);
});

test("output that is not a question stays unfinished; split lines and control characters are handled", () => {
  assert.deepEqual(run(["Waiting", "idle", " for authentication...\r", "\n\x07\x1b]8;;x\x07"]), [{ type: "progress", message: "Waiting for authentication..." }]);
  // A URL with no instructions, ended by the device step.
  assert.deepEqual(run(["Open this URL to sign in:\n  https://a.test/x\nLogged in to A. Credentials saved to /x\n"]), [
    { type: "auth", url: "https://a.test/x", instructions: null },
    { type: "saved" },
  ]);
});
