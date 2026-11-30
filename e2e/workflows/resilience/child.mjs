// [agentic-fork] The process the resilience scenarios start, kill and restart (13 §3): Pi Web's
// workflow service with its trigger manager on an agent dir, driven through JSON lines on stdin
// and reporting JSON lines on stdout. A test node `pi.slow` stands in for a long agent run.
//   node e2e/workflows/resilience/child.mjs <agentDir>
import { createInterface } from "node:readline";
import { createJiti } from "jiti";

const agentDir = process.argv[2];
process.env.PI_CODING_AGENT_DIR = agentDir;
const jiti = createJiti(import.meta.url, { interopDefault: true });
const { createWorkflowService } = await jiti.import("../../../lib/workflows/service.ts");
const { createBuiltinRegistry } = await jiti.import("../../../lib/workflows/nodes/index.ts");
const { subscribeExecutionEvents } = await jiti.import("../../../lib/workflows/engine/events.ts");
const { handleWebhook } = await jiti.import("../../../lib/workflows/triggers/webhook-router.ts");

const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

const slowNode = {
  apiVersion: 1,
  name: "slow",
  displayName: "Slow",
  description: "Waits, like a long agent run",
  icon: "builtin:clock",
  group: ["action"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  properties: [{ name: "ms", displayName: "Milliseconds", type: "number", default: 1000 }],
  async execute(ctx) {
    const ms = Number(ctx.getNodeParameter("ms", 0, 1000));
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      ctx.signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(Object.assign(new Error("aborted"), { code: "canceled" }));
      }, { once: true });
    });
    return [ctx.getInputData().map((item, index) => ({ json: { ...item.json, slept: ms, pid: process.pid }, pairedItem: { item: index } }))];
  },
};

const service = createWorkflowService({ agentDir, assertCwdAllowed: async () => {}, registry: createBuiltinRegistry({ pi: [slowNode] }) });
subscribeExecutionEvents((event) => {
  if (event.type === "node_progress") return;
  say({ event: { type: event.type, executionId: event.executionId, ...(event.node ? { node: event.node } : {}), ...(event.status ? { status: event.status } : {}), ...(event.mode ? { mode: event.mode } : {}) } });
});
await service.started;
say({ ready: true, pid: process.pid, status: service.status, triggers: service.triggers.status });

let shuttingDown = false;
process.on("SIGTERM", () => {
  if (shuttingDown) return;
  shuttingDown = true;
  const grace = Number(process.env.SHUTDOWN_GRACE_MS ?? 5000);
  void (async () => {
    service.triggers.drain();
    await service.manager.shutdown(grace);
    await service.close();
    say({ shutdown: true });
    process.exit(0);
  })();
});

// The trigger manager of a passive process retries the lock; report when it takes over.
let lastStatus = service.triggers.status;
setInterval(() => {
  if (service.triggers.status !== lastStatus) {
    lastStatus = service.triggers.status;
    say({ triggers: lastStatus });
  }
}, 250).unref();

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const command = JSON.parse(line);
  try {
    switch (command.cmd) {
      case "create": {
        const workflow = service.store.create(command.workflow);
        say({ reply: command.id, workflowId: workflow.id });
        break;
      }
      case "activate": {
        service.store.setActive(command.workflowId, true);
        const state = await service.triggers.onSaved(service.store.get(command.workflowId));
        say({ reply: command.id, activation: state });
        break;
      }
      case "run": {
        const workflow = service.store.get(command.workflowId);
        const { executionId } = service.run({ workflow, mode: command.mode ?? "trigger", triggerNode: workflow.nodes[0].name, triggerItems: [{ json: { started: Date.now() } }] });
        say({ reply: command.id, executionId });
        break;
      }
      case "webhookBurst": {
        const counts = {};
        let next = 0;
        const worker = async () => {
          while (next < command.count) {
            next += 1;
            const response = await handleWebhook(service, new Request(`http://localhost/webhook/${command.path}`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.1" }, body: JSON.stringify({ n: next }) }), "production", command.path.split("/"));
            counts[response.status] = (counts[response.status] ?? 0) + 1;
          }
        };
        const started = Date.now();
        await Promise.all(Array.from({ length: command.concurrency ?? 20 }, worker));
        say({ reply: command.id, counts, ms: Date.now() - started, queued: service.manager.queuedCount });
        break;
      }
      case "stats": {
        const handles = typeof process.getActiveResourcesInfo === "function" ? process.getActiveResourcesInfo() : [];
        const { readdirSync } = await import("node:fs");
        let fds = -1;
        try {
          fds = readdirSync("/proc/self/fd").length;
        } catch {
          fds = -1;
        }
        say({ reply: command.id, rss: process.memoryUsage().rss, heap: process.memoryUsage().heapUsed, fds, timers: handles.filter((name) => name === "Timeout").length, handles: handles.length, running: service.manager.runningCount, queued: service.manager.queuedCount });
        break;
      }
      case "prune": {
        say({ reply: command.id, result: await service.prune() });
        break;
      }
      case "sql": {
        const statement = service.db.prepare(command.sql);
        say({ reply: command.id, rows: command.all ? statement.all(...(command.params ?? [])) : statement.run(...(command.params ?? [])) });
        break;
      }
      default:
        say({ reply: command.id, error: `unknown command ${command.cmd}` });
    }
  } catch (error) {
    say({ reply: command.id, error: error instanceof Error ? error.message : String(error) });
  }
}
