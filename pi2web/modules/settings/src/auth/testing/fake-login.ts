// A stand-in for `pi auth login <provider>` in a terminal, for the login
// tests: pi 1.7's wording, an echo for questions and none for secrets.
// Answers it got are appended to $FAKE_LOGIN_LOG.
import { appendFileSync } from "node:fs";

const [, , , , provider = "", flag] = process.argv;
let input = "";
const waiters: ((line: string) => void)[] = [];
process.stdin.on("data", (chunk: Buffer) => {
  input += chunk.toString("utf8");
  for (let end = input.indexOf("\r"); end !== -1 && waiters.length > 0; end = input.indexOf("\r")) {
    const line = input.slice(0, end);
    input = input.slice(end + 1);
    waiters.shift()?.(line);
  }
});
const out = (text: string) => process.stdout.write(text.replaceAll("\n", "\r\n"));
function ask(message: string, secret = false): Promise<string> {
  out(message);
  return new Promise((resolve) => waiters.push((line) => {
    if (process.env.FAKE_LOGIN_LOG) appendFileSync(process.env.FAKE_LOGIN_LOG, `${line}\n`);
    out(secret ? "\n" : `${line}\r\n`);
    resolve(line);
  }));
}
const saved = (what: string) => {
  out(`${what}. Credentials saved to /home/u/.pi/agent/auth.json\nThe ${provider} model catalog could not be refreshed; pi retries on next start.\n`);
  process.stdout.write("", () => process.exit(0));
};

if (provider === "keyprov" && flag === "--api-key") {
  await ask("Enter Key Provider API key: ", true);
  saved("Saved API key for Key Provider");
} else if (provider === "oauthprov") {
  out("Open this URL to sign in:\n  https://auth.example.com/authorize?state=s1\nComplete login in your browser. If the browser is on another machine, paste the final redirect URL here.\n");
  out('To use "Copy code login (headless)" instead, run "pi auth login oauthprov --no-browser"\n');
  const code = await ask("Complete login in your browser, or paste the authorization code / redirect URL here: (http://localhost:53692/callback): ");
  if (code === "good-code") saved("Logged in to OAuth Provider");
  else {
    process.stderr.write("Failed to log in to OAuth Provider: Invalid authorization code\r\n");
    process.exit(1);
  }
} else if (provider === "device") {
  const host = await ask("GitHub Enterprise URL/domain (blank for github.com) (company.ghe.com): ");
  out(`Open https://${host || "github.com"}/login/device and enter code: AB12-CD34\nWaiting for authentication...\n`);
  setTimeout(() => saved("Logged in to Device"), 200);
} else if (provider === "choice") {
  out("Select Amazon Bedrock authentication method:\n  1. Bearer token\n  2. AWS profile - from ~/.aws\n");
  const picked = await ask("Select 1-2: ");
  if (picked !== "1") process.exit(1);
  await ask("Enter Amazon Bedrock bearer token: ", true);
  saved("Saved API key for Amazon Bedrock");
} else if (provider === "more") {
  await ask("Enter Vertex API key: ", true);
  await ask("Google Cloud project: ");
  saved("Saved API key for Vertex");
} else if (provider === "hang") {
  out("Open this URL to sign in:\n  https://auth.example.com/authorize\n");
  setInterval(() => {}, 1000);
} else if (provider === "javascript") {
  out("Open this URL to sign in:\n  javascript:alert(1)\nOpen javascript:alert(1) and enter code: X\n");
  process.exit(1);
} else {
  process.stderr.write(`Unknown provider "${provider}".\r\nProviders: anthropic, openai\r\n`);
  process.exit(1);
}
