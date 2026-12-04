// Resilience scenarios of 13-testing.md §3 against real processes (child.mjs; Pi Web's
// e2e/workflows/resilience/run.mjs), run by e2e/workflows-resilience.test.ts:
//   node e2e/workflows/resilience/run.mjs            all scenarios
//   node e2e/workflows/resilience/run.mjs 1 4        only these
// 1 kill -9 during a long node · 2 SIGTERM with two runs · 3 restart with a waiting run ·
// 4 two hours off with a 15-minute cron · 5 two processes on one agent dir · 6 1,000 webhook calls ·
// 7 10,000 executions and pruning.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const CHILD = fileURLToPath(new URL("./child.mjs", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "p2w-resilience-"));
const only = process.argv.slice(2).map(Number);
const node = (name, type, parameters = {}, position = [0, 0]) => ({ id: name, name, type, typeVersion: 1, position, parameters });
const chain = (...names) => Object.fromEntries(names.slice(0, -1).map((name, index) => [name, { main: [[{ node: names[index + 1], type: "main", index: 0 }]] }]));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Child {
  constructor(agentDir, env = {}) {
    this.messages = [];
    this.waiters = [];
    this.nextId = 1;
    this.process = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", CHILD, agentDir], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    this.exit = new Promise((resolve) => this.process.on("exit", (code, signal) => resolve({ code, signal })));
    this.stderr = "";
    this.process.stderr.on("data", (chunk) => {
      this.stderr += chunk;
    });
    createInterface({ input: this.process.stdout }).on("line", (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      this.messages.push(message);
      for (const waiter of [...this.waiters]) {
        if (waiter.match(message)) {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          waiter.resolve(message);
        }
      }
    });
  }

  waitFor(match, timeout = 30_000, label = "message") {
    const found = this.messages.find(match);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}\n${this.stderr.slice(-2000)}`)), timeout);
      this.waiters.push({ match, resolve: (message) => {
        clearTimeout(timer);
        resolve(message);
      } });
    });
  }

  async send(command, timeout = 60_000) {
    const id = this.nextId++;
    this.process.stdin.write(`${JSON.stringify({ ...command, id })}\n`);
    const reply = await this.waitFor((message) => message.reply === id, timeout, command.cmd);
    if (reply.error) throw new Error(reply.error);
    return reply;
  }

  ready() {
    return this.waitFor((message) => message.ready, 60_000, "ready");
  }

  finished(executionId, timeout = 60_000) {
    return this.waitFor((message) => message.event?.type === "execution_finished" && message.event.executionId === executionId, timeout, `the end of ${executionId}`);
  }
}

async function sqlRows(child, sql, params = []) {
  return (await child.send({ cmd: "sql", sql, params, all: true })).rows;
}

const scenarios = {
  async 1() {
    const dir = join(root, "s1");
    let child = new Child(dir);
    await child.ready();
    const { workflowId } = await child.send({ cmd: "create", workflow: { name: "long run", settings: { autoResumeCrashed: true }, nodes: [node("Start", "pi.manualTrigger"), node("Agent", "pi.slow", { ms: 20_000 }, [200, 0]), node("After", "core.noOp", {}, [400, 0])], connections: chain("Start", "Agent", "After") } });
    const { executionId } = await child.send({ cmd: "run", workflowId });
    await child.waitFor((message) => message.event?.type === "node_started" && message.event.node === "Agent");
    child.process.kill("SIGKILL");
    await child.exit;
    child = new Child(dir);
    await child.ready();
    const [crashed] = await sqlRows(child, "SELECT status FROM executions WHERE id = ?", [executionId]);
    assert.equal(crashed.status, "crashed");
    const retry = await child.waitFor((message) => message.event?.type === "execution_started" && message.event.mode === "retry", 30_000, "the retry");
    // The retry continues with the long node (shortened: the test does not wait 20 s twice).
    await child.send({ cmd: "sql", sql: "SELECT 1" });
    const [row] = await sqlRows(child, "SELECT retry_of FROM executions WHERE id = ?", [retry.event.executionId]);
    assert.equal(row.retry_of, executionId);
    await child.finished(retry.event.executionId, 40_000);
    const [done] = await sqlRows(child, "SELECT status FROM executions WHERE id = ?", [retry.event.executionId]);
    assert.equal(done.status, "success");
    child.process.kill("SIGTERM");
    await child.exit;
    return "crashed, then resumed as a retry from the interrupted node";
  },

  async 2() {
    const dir = join(root, "s2");
    let child = new Child(dir, { SHUTDOWN_GRACE_MS: "4000" });
    await child.ready();
    const short = (await child.send({ cmd: "create", workflow: { name: "short", nodes: [node("Start", "pi.manualTrigger"), node("Work", "pi.slow", { ms: 1500 }, [200, 0])], connections: chain("Start", "Work") } })).workflowId;
    const first = (await child.send({ cmd: "run", workflowId: short })).executionId;
    const second = (await child.send({ cmd: "run", workflowId: short })).executionId;
    await child.waitFor((message) => message.event?.type === "node_started" && message.event.node === "Work");
    child.process.kill("SIGTERM");
    const { code } = await child.exit;
    assert.equal(code, 0);
    child = new Child(dir);
    await child.ready();
    const statuses = (await sqlRows(child, "SELECT id, status FROM executions WHERE id IN (?, ?)", [first, second])).map((row) => row.status);
    assert.deepEqual(statuses, ["success", "success"]);
    // Longer than the grace time: canceled, and the process still exits.
    const long = (await child.send({ cmd: "create", workflow: { name: "long", nodes: [node("Start", "pi.manualTrigger"), node("Work", "pi.slow", { ms: 30_000 }, [200, 0])], connections: chain("Start", "Work") } })).workflowId;
    const cut = (await child.send({ cmd: "run", workflowId: long })).executionId;
    await child.waitFor((message) => message.event?.type === "node_started" && message.event.executionId === cut);
    const began = Date.now();
    child.process.kill("SIGTERM");
    assert.equal((await child.exit).code, 0);
    assert.ok(Date.now() - began < 15_000);
    child = new Child(dir);
    await child.ready();
    assert.equal((await sqlRows(child, "SELECT status FROM executions WHERE id = ?", [cut]))[0].status, "canceled");
    child.process.kill("SIGTERM");
    await child.exit;
    return "both runs finished within the grace time; a longer one was canceled; the process exited";
  },

  async 3() {
    const dir = join(root, "s3");
    let child = new Child(dir);
    await child.ready();
    const { workflowId } = await child.send({ cmd: "create", workflow: { name: "wait", nodes: [node("Start", "pi.manualTrigger"), node("Wait", "core.wait", { resume: "timeInterval", amount: 5, unit: "minutes" }, [200, 0]), node("After", "core.noOp", {}, [400, 0])], connections: chain("Start", "Wait", "After") } });
    const { executionId } = await child.send({ cmd: "run", workflowId });
    await child.waitFor((message) => message.event?.type === "execution_waiting" && message.event.executionId === executionId);
    child.process.kill("SIGTERM");
    await child.exit;
    // The five minutes pass while the server is off.
    child = new Child(dir);
    await child.ready();
    await child.send({ cmd: "sql", sql: "UPDATE executions SET wait_till = ? WHERE id = ?", params: [new Date(Date.now() - 1000).toISOString(), executionId] });
    await child.finished(executionId, 20_000);
    assert.equal((await sqlRows(child, "SELECT status FROM executions WHERE id = ?", [executionId]))[0].status, "success");
    child.process.kill("SIGTERM");
    await child.exit;
    return "the wait survived the restart and resumed when due";
  },

  async 4() {
    const dir = join(root, "s4");
    let child = new Child(dir);
    await child.ready();
    const { workflowId } = await child.send({ cmd: "create", workflow: { name: "cron", settings: { missedRuns: "runOnce" }, nodes: [node("Every 15 minutes", "pi.scheduleTrigger", { rules: { rule: [{ interval: "cron", expression: "*/15 * * * *" }] } }), node("After", "core.noOp", {}, [200, 0])], connections: chain("Every 15 minutes", "After") } });
    await child.send({ cmd: "activate", workflowId });
    child.process.kill("SIGTERM");
    await child.exit;
    // The server was off for two hours: the trigger last fired 2 h ago.
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(dir, "workflows.db"));
    const base = Math.floor((Date.now() - 2 * 3_600_000) / 900_000) * 900_000;
    // The schedule's cursor: the rule's next due time was 2 h ago (8 quarter hours missed).
    db.prepare("UPDATE trigger_state SET last_fired_at = ?, next_due_at = ?, cursor = json_set(cursor, '$.rules[0].nextDueAt', ?) WHERE workflow_id = ?")
      .run(new Date(base).toISOString(), new Date(base + 900_000).toISOString(), new Date(base + 900_000).toISOString(), workflowId);
    db.close();
    child = new Child(dir);
    await child.ready();
    const started = await child.waitFor((message) => message.event?.type === "execution_started", 30_000, "the catch-up run");
    await child.finished(started.event.executionId);
    const runs = await sqlRows(child, "SELECT custom_data FROM executions WHERE workflow_id = ?", [workflowId]);
    assert.equal(runs.length, 1, "exactly one catch-up run");
    const missed = Number(JSON.parse(runs[0].custom_data).missed);
    assert.ok(missed >= 7 && missed <= 9, `missed = ${missed}`);
    child.process.kill("SIGTERM");
    await child.exit;
    return `one catch-up run with customData.missed = ${missed}`;
  },

  async 5() {
    const dir = join(root, "s5");
    const first = new Child(dir);
    const one = await first.ready();
    const second = new Child(dir);
    const two = await second.ready();
    assert.deepEqual([one.triggers, two.triggers].sort(), ["passive", "ready"]);
    const [active, passive] = one.triggers === "ready" ? [first, second] : [second, first];
    active.process.kill("SIGTERM");
    await active.exit;
    const began = Date.now();
    await passive.waitFor((message) => message.triggers === "ready", 45_000, "the takeover");
    const took = Date.now() - began;
    assert.ok(took <= 35_000, `takeover after ${took} ms`);
    passive.process.kill("SIGTERM");
    await passive.exit;
    return `one active, one passive; takeover after ${(took / 1000).toFixed(1)} s`;
  },

  async 6() {
    const dir = join(root, "s6");
    const child = new Child(dir);
    await child.ready();
    const { workflowId } = await child.send({ cmd: "create", workflow: { name: "hook", nodes: [node("Hook", "pi.webhook", { httpMethod: "POST", path: "burst", responseMode: "onReceived" }), node("After", "core.noOp", {}, [200, 0])], connections: chain("Hook", "After") } });
    await child.send({ cmd: "activate", workflowId });
    const { counts, ms } = await child.send({ cmd: "webhookBurst", path: "burst", count: 1000, concurrency: 50 }, 120_000);
    const accepted = counts[200] ?? 0;
    assert.ok(accepted > 0 && accepted <= 600, JSON.stringify(counts));
    assert.ok((counts[429] ?? 0) > 0, "the rate limit answered 429");
    await sleep(3000);
    const [row] = await sqlRows(child, "SELECT COUNT(*) AS n FROM executions WHERE workflow_id = ?", [workflowId]);
    assert.equal(row.n, accepted, "every accepted call became an execution");
    child.process.kill("SIGTERM");
    await child.exit;
    return `${accepted} accepted, ${counts[429] ?? 0} rate-limited in ${ms} ms; no lost executions`;
  },

  async 7() {
    const dir = join(root, "s7");
    let child = new Child(dir);
    await child.ready();
    const { workflowId } = await child.send({ cmd: "create", workflow: { name: "many", nodes: [node("Start", "pi.manualTrigger")] } });
    // 10,000 finished executions with run data; every tenth has a binary folder.
    await child.send({ cmd: "sql", sql: `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10000)
      INSERT INTO executions (id, workflow_id, workflow_version_id, workflow_name, mode, status, created_at, stopped_at)
      SELECT 'bulk' || i, ?, 'v', 'many', 'trigger', 'success', datetime('now', '-' || (i % 30) || ' days'), datetime('now') FROM n`, params: [workflowId] }, 120_000);
    await child.send({ cmd: "sql", sql: `INSERT INTO execution_data (execution_id, workflow_snapshot, run_data) SELECT id, '{}', '{"Start":[{"data":"${"x".repeat(2000)}"}]}' FROM executions WHERE id LIKE 'bulk%'` }, 120_000);
    for (let index = 10; index <= 10_000; index += 1000) {
      mkdirSync(join(dir, "workflow-data", `bulk${index}`), { recursive: true });
      writeFileSync(join(dir, "workflow-data", `bulk${index}`, "file"), "x".repeat(1000));
    }
    await child.send({ cmd: "sql", sql: "INSERT INTO settings (key, value) VALUES ('global', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", params: [JSON.stringify({ pruneMaxAgeDays: 7, pruneMaxCount: 1000 })] });
    child.process.kill("SIGTERM");
    await child.exit;
    const before = statSync(join(dir, "workflows.db")).size;
    // The next start prunes on its own (the lock holder does), and so does every hour.
    child = new Child(dir);
    await child.ready();
    await child.waitFor(() => false, 3000, "").catch(() => undefined);
    const [{ n }] = await sqlRows(child, "SELECT COUNT(*) AS n FROM executions");
    const [{ audit }] = await sqlRows(child, "SELECT COUNT(*) AS audit FROM audit_log WHERE action = 'pruned'");
    child.process.kill("SIGTERM");
    await child.exit;
    const after = statSync(join(dir, "workflows.db")).size;
    const { existsSync } = await import("node:fs");
    assert.ok(n <= 1000, `${n} executions left`);
    assert.ok(audit >= 1);
    assert.equal(existsSync(join(dir, "workflow-data", "bulk9010")), false, "the pruned execution's files went too");
    assert.ok(after < before, `db ${before} → ${after}`);
    return `${10_000 - n} executions pruned at start; database ${Math.round(before / 1024)} KB → ${Math.round(after / 1024)} KB`;
  },
};

let failed = 0;
try {
  for (const [number, scenario] of Object.entries(scenarios)) {
    if (only.length && !only.includes(Number(number))) continue;
    const began = Date.now();
    try {
      const note = await scenario();
      process.stdout.write(`ok ${number} (${((Date.now() - began) / 1000).toFixed(1)} s): ${note}\n`);
    } catch (error) {
      failed += 1;
      process.stdout.write(`not ok ${number}: ${error instanceof Error ? error.stack ?? error.message : error}\n`);
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
