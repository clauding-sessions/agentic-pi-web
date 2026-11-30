// [agentic-fork] Soak test (13-testing.md §3): 20 active workflows, each on a schedule with a slow node
// (standing in for an agent) and a Code node, in one Pi Web workflow process. Samples RSS, open
// file descriptors, timers and handles; at the end: RSS growth after warm-up < 10 %, no growing
// FDs or timers, no lost runs.
//   SOAK_MS=86400000 SOAK_INTERVAL_S=60 node e2e/workflows/resilience/soak.mjs    the real 24 h
//   node e2e/workflows/resilience/soak.mjs                                         a 3-minute check
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const DURATION = Number(process.env.SOAK_MS ?? 180_000);
const INTERVAL_S = Math.max(10, Number(process.env.SOAK_INTERVAL_S ?? 10));
const WORKFLOWS = Number(process.env.SOAK_WORKFLOWS ?? 20);
const CHILD = fileURLToPath(new URL("./child.mjs", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "pi-web-soak-"));

const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", CHILD, join(dir, "agent")], { stdio: ["pipe", "pipe", "inherit"] });
const pending = new Map();
let nextId = 1;
let ready;
const readyPromise = new Promise((resolve) => {
  ready = resolve;
});
let finished = 0;
let failed = 0;
createInterface({ input: child.stdout }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.ready) ready(message);
  if (message.event?.type === "execution_finished") {
    finished += 1;
    if (message.event.status !== "success") failed += 1;
  }
  if (message.reply && pending.has(message.reply)) {
    pending.get(message.reply)(message);
    pending.delete(message.reply);
  }
});
const send = (command) => new Promise((resolve) => {
  const id = nextId++;
  pending.set(id, resolve);
  child.stdin.write(`${JSON.stringify({ ...command, id })}\n`);
});

try {
  await readyPromise;
  for (let index = 0; index < WORKFLOWS; index += 1) {
    const { workflowId } = await send({ cmd: "create", workflow: {
      name: `soak ${index}`,
      settings: { saveDataSuccessExecution: "none" },
      nodes: [
        { id: "s", name: "Every interval", type: "pi.scheduleTrigger", typeVersion: 1, position: [0, 0], parameters: { rules: { rule: [{ interval: "seconds", secondsInterval: INTERVAL_S }] } } },
        { id: "a", name: "Agent", type: "pi.slow", typeVersion: 1, position: [200, 0], parameters: { ms: 100 } },
        { id: "c", name: "Code", type: "core.code", typeVersion: 1, position: [400, 0], parameters: { language: "javaScript", jsCode: "return $input.all().map((item) => ({ json: { ...item.json, sum: Array.from({ length: 1000 }, (_, i) => i).reduce((a, b) => a + b, 0) } }));" } },
      ],
      connections: { "Every interval": { main: [[{ node: "Agent", type: "main", index: 0 }]] }, Agent: { main: [[{ node: "Code", type: "main", index: 0 }]] } },
    } });
    await send({ cmd: "activate", workflowId });
  }
  const samples = [];
  const began = Date.now();
  while (Date.now() - began < DURATION) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(15_000, DURATION / 8)));
    const stats = await send({ cmd: "stats" });
    samples.push({ at: Date.now() - began, rss: stats.rss, fds: stats.fds, timers: stats.timers, handles: stats.handles, finished, failed });
    console.log(`${Math.round((Date.now() - began) / 1000)} s · rss ${(stats.rss / 1024 / 1024).toFixed(1)} MB · fds ${stats.fds} · timers ${stats.timers} · handles ${stats.handles} · runs ${finished} (${failed} failed)`);
  }
  // Warm-up: the first quarter (JIT, worker pool, caches); then the comparison.
  const warm = samples[Math.floor(samples.length / 4)];
  const last = samples[samples.length - 1];
  const expected = WORKFLOWS * Math.floor(DURATION / 1000 / INTERVAL_S);
  assert.equal(failed, 0, "no failed runs");
  assert.ok(finished >= expected * 0.9, `${finished} runs, expected about ${expected}`);
  assert.ok(last.rss <= warm.rss * 1.1, `RSS grew ${((last.rss / warm.rss - 1) * 100).toFixed(1)} % after warm-up`);
  assert.ok(last.fds <= warm.fds + 5, `open FDs ${warm.fds} → ${last.fds}`);
  assert.ok(last.timers <= warm.timers + WORKFLOWS, `timers ${warm.timers} → ${last.timers}`);
  console.log(`soak ok: ${finished} runs in ${Math.round(DURATION / 1000)} s, RSS ${(warm.rss / 1024 / 1024).toFixed(1)} → ${(last.rss / 1024 / 1024).toFixed(1)} MB, FDs ${warm.fds} → ${last.fds}`);
} finally {
  child.kill("SIGTERM");
  rmSync(dir, { recursive: true, force: true });
}
