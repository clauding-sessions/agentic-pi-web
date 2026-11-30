// Measures what a pi process per session costs: start time, memory and time
// to first token, with the real system pi and a mock model (no network).
// Usage: node tools/measure.ts [counts...]   e.g. node tools/measure.ts 1 5 20
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prompt } from "@pi2web/pi-rpc";
import { startMockLlm, writeMockAgentDir } from "@pi2web/pi-rpc/testing";
import { ProcessManager, resolvePiPath, type SessionProcess } from "@pi2web/server";

const counts = process.argv.slice(2).map(Number).filter((n) => n > 0);
const piPath = resolvePiPath(process.env);
if (!piPath) throw new Error("pi not found");

const rssKb = (pid: number | undefined): number =>
  pid === undefined ? 0 : Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim()) || 0;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
const mb = (kb: number) => (kb / 1024).toFixed(0);
const print = (line: string) => process.stdout.write(`${line}\n`);

async function firstToken(proc: SessionProcess): Promise<number> {
  const started = performance.now();
  const token = new Promise<number>((resolve) => {
    const off = proc.client.onEvent((e) => {
      const update = e.assistantMessageEvent as { type?: string } | undefined;
      if (e.type === "message_update" && update?.type === "text_delta") {
        off();
        resolve(performance.now() - started);
      }
    });
  });
  const settled = new Promise<void>((resolve) => proc.client.onEvent((e) => e.type === "agent_settled" && resolve()));
  await prompt(proc.client, { message: "hi" });
  const ms = await token;
  await settled;
  return ms;
}

const llm = await startMockLlm();
const home = mkdtempSync(join(tmpdir(), "p2w-measure-"));
writeMockAgentDir(join(home, "agent"), llm.baseUrl);
const version = execFileSync(piPath, ["--version"], { encoding: "utf8" }).trim();
print(`pi ${version}, node ${process.version}, ${process.platform}/${process.arch}`);
print("| sessions | start (median, ms) | start (all, ms) | RSS per pi (median, MB) | RSS total (MB) | first token (median, ms) |");
print("| --- | --- | --- | --- | --- | --- |");

for (const n of counts.length ? counts : [1, 5, 20]) {
  const m = new ProcessManager({
    piPath,
    baseArgs: ["--agent-dir", join(home, "agent")],
    env: { PATH: process.env.PATH, HOME: home, PI_OFFLINE: "1" },
    idleTimeoutMs: 0,
    maxProcesses: n,
    log: { warn: (w) => console.warn(w) },
  });
  const all = performance.now();
  const starts: number[] = [];
  const procs = await Promise.all(
    Array.from({ length: n }, async () => {
      const t = performance.now();
      const proc = await m.open({ cwd: home });
      starts.push(performance.now() - t);
      return proc;
    }),
  );
  const allMs = performance.now() - all;
  const tokens: number[] = [];
  for (const proc of procs) tokens.push(await firstToken(proc));
  const rss = procs.map((p) => rssKb(p.client.pid));
  const total = rss.reduce((a, b) => a + b, 0);
  print(`| ${n} | ${median(starts).toFixed(0)} | ${allMs.toFixed(0)} | ${mb(median(rss))} | ${mb(total)} | ${median(tokens).toFixed(0)} |`);
  await m.closeAll();
}

await llm.close();
rmSync(home, { recursive: true, force: true });
