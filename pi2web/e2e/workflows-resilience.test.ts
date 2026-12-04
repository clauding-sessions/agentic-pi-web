// The workflow engine's resilience scenarios (T9.6, spec 13 §3, P5 A5.1; run by `npm run test:slow`) against
// real processes: workflows/resilience/run.mjs starts, kills and restarts the
// workflow service (child.mjs) on a data folder of its own. No pi, no browser.
// The 24-hour soak (Pi Web's soak.mjs) is not part of the suite.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";

const RUN = new URL("./workflows/resilience/run.mjs", import.meta.url).pathname;

async function scenario(number: number): Promise<void> {
  const child = spawn(process.execPath, [RUN, String(number)], { env: { PATH: process.env.PATH ?? "" } });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
  assert.equal(code, 0, out.slice(-4000));
  assert.match(out, new RegExp(`^ok ${number} `, "m"));
}

const scenarios: [number, string][] = [
  [1, "kill -9 during a long node: crashed, then resumed as a retry"],
  [2, "SIGTERM with two runs: both finish within the grace time, a longer one is canceled"],
  [3, "a restart with a waiting run: it resumes when due"],
  [4, "two hours off with a 15-minute cron: exactly one catch-up run"],
  [5, "two processes on one data folder: one passive, takeover after the first ends"],
  [6, "1,000 webhook calls: the rate limit holds, no accepted call is lost"],
  [7, "10,000 executions: pruning at start, files and database shrink"],
];

for (const [number, name] of scenarios) {
  test(`resilience ${number}: ${name}`, { timeout: 120_000 }, () => scenario(number));
}
