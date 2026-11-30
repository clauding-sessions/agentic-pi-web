import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// 06-pi-agent.md §3 (attachments) and §5.2 (subagent costs count toward the node's budget while
// the subagents run), with a fake session driver: no model, no Pi session.
const jiti = createJiti(import.meta.url, { interopDefault: true });
const root = mkdtempSync(join(tmpdir(), "pi-web-workflow-run-"));
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
test.after(() => rmSync(root, { recursive: true, force: true }));
const { createWorkflowService } = await jiti.import("../service.ts");
const { setAgentSessionDriver } = await jiti.import("./session.ts");
const service = createWorkflowService({ agentDir: join(root, "agent"), assertCwdAllowed: async () => {}, startTriggers: false });
test.after(() => service.close());

/** A session that answers every prompt with `script(session, message)`. */
function fakeSession(id, script) {
  const listeners = new Set();
  let running = false;
  const session = {
    sessionId: id,
    sessionFile: join(root, `${id}.jsonl`),
    prompts: [],
    emit: (event) => listeners.forEach((listener) => listener(event)),
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isRunning: () => running,
    isAlive: () => true,
    aborted: false,
    async send(command) {
      if (command.type === "get_state") return { model: { provider: "fake", id: "model" } };
      if (command.type === "abort") {
        session.aborted = true;
        running = false;
        return null;
      }
      if (command.type === "get_last_assistant_text") return { text: "done" };
      if (command.type === "prompt") {
        session.prompts.push(command);
        running = true;
        void Promise.resolve(script(session, command)).then((keepRunning) => {
          if (!keepRunning) running = false;
        });
      }
      return null;
    },
  };
  return session;
}

function answer(session, text = "done") {
  session.emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], usage: { input: 1, output: 1, cost: { total: 0 } }, stopReason: "stop" } });
  session.emit({ type: "turn_end" });
}

function agentWorkflow(name, parameters, cwd) {
  return service.store.create({
    name,
    nodes: [
      { id: "s", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "a", name: "Agent", type: "pi.agent", typeVersion: 1, position: [300, 0], parameters: { cwd, prompt: "Look at the input", ...parameters } },
    ],
    connections: { Start: { main: [[{ node: "Agent", type: "main", index: 0 }]] } },
  });
}

async function run(workflow, items) {
  const handle = service.run({ workflow, mode: "manual", triggerNode: "Start", triggerItems: items });
  const [summary, result] = await Promise.all([handle.done, handle.result]);
  return { summary, result, agent: result.runData.Agent?.[0] };
}

test("attachments: images go with the prompt, other files land in the project and are named", async (t) => {
  const project = mkdtempSync(join(root, "project-"));
  let session;
  let seenFiles = [];
  t.after(setAgentSessionDriver({
    hasUnsettledSubagents: () => false,
    createSession: async () => {
      session = fakeSession("attach", (current, command) => {
        // While the agent runs, the files are on disk.
        seenFiles = [...command.message.matchAll(/^- (\S+) \(/gm)].map((match) => ({ path: match[1], text: existsSync(match[1]) ? readFileSync(match[1], "utf8") : null }));
        answer(current);
      });
      return session;
    },
  }));
  const png = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");
  const items = [{
    json: {},
    binary: {
      photo: { id: "p", mimeType: "image/png", fileName: "photo.png", fileSize: 8, data: png },
      report: { id: "r", mimeType: "text/csv", fileName: "../report.csv", fileSize: 7, data: Buffer.from("a,b\n1,2").toString("base64") },
    },
  }];
  const { summary } = await run(agentWorkflow("Attachments", { attachments: "photo, report, missing" }, project), items);
  assert.equal(summary.status, "success", summary.errorMessage);
  const prompt = session.prompts[0];
  assert.deepEqual(prompt.images, [{ type: "image", data: png, mimeType: "image/png" }]);
  assert.match(prompt.message, /Attached files \(read them from disk\):/);
  assert.equal(seenFiles.length, 1);
  assert.match(seenFiles[0].path, /\.pi-web\/workflow-inputs\/.+\/report\.csv$/);
  assert.equal(seenFiles[0].text, "a,b\n1,2");
  // Removed after the run; the folder above keeps a .gitignore.
  assert.equal(existsSync(seenFiles[0].path), false);
  assert.equal(readFileSync(join(project, ".pi-web", "workflow-inputs", ".gitignore"), "utf8"), "*\n");
});

test("a subagent's cost counts toward the node budget while it runs, and the subagent is stopped", async (t) => {
  const project = mkdtempSync(join(root, "project-"));
  let childCost = 0;
  const aborted = [];
  let session;
  t.after(setAgentSessionDriver({
    hasUnsettledSubagents: () => false,
    sessionUsage: async (sessionId) => (sessionId === "child" ? { costUsd: childCost, tokens: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 } } : null),
    abortSession: async (sessionId) => {
      aborted.push(sessionId);
    },
    createSession: async () => {
      session = fakeSession("parent", (current) => {
        // A foreground subagent: the tool call runs while the child spends money.
        current.emit({ type: "tool_execution_start", toolCallId: "c1", toolName: "agent" });
        current.emit({ type: "tool_execution_update", toolCallId: "c1", toolName: "agent", partialResult: { details: { kind: "pi-web-subagent", sessionId: "child", profile: "scout", status: "running" } } });
        const timer = setInterval(() => {
          childCost += 0.2;
        }, 200);
        timer.unref();
        return true; // keeps running until aborted
      });
      return session;
    },
  }));
  const started = Date.now();
  const { summary, agent } = await run(agentWorkflow("Budget", { limits: { maxCostUsd: 0.5, timeoutMs: 60_000 } }, project), [{ json: {} }]);
  assert.equal(summary.status, "error");
  assert.equal(agent.error.code, "budget_exceeded");
  assert.ok(Date.now() - started < 20_000, "stopped mid-run, not at the timeout");
  assert.equal(session.aborted, true);
  assert.deepEqual(aborted, ["child"]);
});
