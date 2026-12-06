// A child's run in its own pi (subagent-run.ts) and a parent's waiting reports
// (subagent-reports.ts), on stand-ins for pi's API: the task as the user's
// words, the turn limit, the outcome from the run's entries, a report steered
// in at a turn boundary or handed over when the run ends. The real pi runs in
// modules/subagents/src/subagents.integration.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionApi, ExtensionContext } from "./pi-api.ts";
import { ChildRun, runUsage, TURN_LIMIT_INSTRUCTION } from "./subagent-run.ts";
import { ParentReports } from "./subagent-reports.ts";

function fakes(entries: unknown[] = [], state = { idle: true, pending: false }) {
  const sent: { user?: string; message?: unknown; options?: unknown }[] = [];
  const pi = {
    sendUserMessage: (text: string) => sent.push({ user: text }),
    sendMessage: (message: unknown, options: unknown) => sent.push({ message, options }),
  } as unknown as ExtensionApi;
  const ctx = {
    isIdle: () => state.idle,
    hasPendingMessages: () => state.pending,
    signal: undefined,
    sessionManager: { getEntries: () => entries },
  } as unknown as ExtensionContext;
  return { pi, ctx, sent, state };
}

const assistant = (id: string, text: string, extra: Record<string, unknown> = {}) => ({
  type: "message",
  id,
  message: { role: "assistant", provider: "p", model: "m", content: [{ type: "text", text }], stopReason: "stop", usage: { input: 2, output: 1, totalTokens: 3, cost: { total: 0.5 } }, ...extra },
});

test("the task is sent as the user's words; a bad or busy run is refused", () => {
  const { pi, ctx, sent, state } = fakes();
  const run = new ChildRun(pi);
  run.start({ task: "/deploy everything" }, ctx);
  assert.deepEqual(sent, [{ user: "/deploy everything" }], "never a command: pi's sendUserMessage does not expand it");
  for (const bad of [{}, { task: " " }, { task: "x", maxTurns: 0 }, { task: "x", maxTurns: 1.5 }]) assert.throws(() => run.start(bad, ctx), /Invalid subagent run/);
  state.idle = false;
  assert.throws(() => run.start({ task: "x" }, ctx), /still running/);
});

test("max_turns: one wrap-up turn is steered in, then every tool call is refused and the run fails at its limit", () => {
  const entries: unknown[] = [];
  const { pi, ctx, sent } = fakes(entries);
  const run = new ChildRun(pi);
  run.start({ task: "t", maxTurns: 2 }, ctx);
  run.turnEnd({ toolResults: [{}] }, ctx);
  assert.equal(run.toolCallBlock(), undefined);
  assert.equal(sent.length, 1);
  run.turnEnd({ toolResults: [{}] }, ctx);
  assert.deepEqual(sent[1], { message: { customType: "pi-web:subagent-turn-limit", content: TURN_LIMIT_INSTRUCTION, display: true }, options: { deliverAs: "steer" } });
  assert.equal(run.atLimit(), true);
  assert.deepEqual(run.toolCallBlock(), { block: true, reason: "Subagent reached its turn limit (2).", terminate: true });
  entries.push(assistant("a1", "partial"));
  const outcome = run.outcome(ctx);
  assert.equal(outcome?.status, "failed");
  assert.match(outcome?.error ?? "", /turn limit \(2\)/);
  assert.equal(outcome?.result, "partial");
  assert.equal(run.outcome(ctx), undefined, "read once");
});

test("the outcome reads only the run's entries, as pi projects them: a dropped draft is gone, a replaced one rewritten", () => {
  const entries: unknown[] = [assistant("old", "earlier run")];
  const { pi, ctx } = fakes(entries);
  const run = new ChildRun(pi);
  run.start({ task: "t" }, ctx);
  entries.push(
    assistant("d1", "truncated draft", { stopReason: "length" }),
    { type: "context_edit", id: "e1", targetId: "d1", replacement: null },
    assistant("a2", "first answer"),
    { type: "context_edit", id: "e2", targetId: "a2", replacement: { content: "edited answer" } },
    assistant("a3", "final"),
  );
  const outcome = run.outcome(ctx);
  assert.deepEqual({ status: outcome?.status, result: outcome?.result }, { status: "completed", result: "edited answer\n\nfinal" });
  assert.deepEqual(outcome?.usage.map((u) => [u.provider, u.model, u.usage.input, u.usage.cost.total]), [["p", "m", 6, 1.5]]);
});

test("usage is summed per provider and the model that answered", () => {
  const usage = runUsage([assistant("a", "x", { responseModel: "m-2025" }), assistant("b", "y"), { type: "message", message: { role: "user", content: "u" } }]);
  assert.deepEqual(usage.map((u) => [u.model, u.usage.totalTokens]), [["m-2025", 3], ["m", 3]]);
});

test("a report reaches an idle parent at once, a running one at its next clean turn boundary", async () => {
  const { pi, ctx, sent, state } = fakes();
  let limit = false;
  const reports = new ParentReports(pi, () => limit);
  const report = { customType: "pi-web:subagent-notification", content: "Report", details: { sessionId: "c1", completedAt: "t1" } };
  await reports.deliver(report, ctx);
  assert.deepEqual(sent.pop()?.options, { triggerTurn: true });

  state.idle = false;
  const delivered = reports.deliver(report, ctx);
  reports.turnEnd({ message: { stopReason: "error" } }, ctx);
  state.pending = true;
  reports.turnEnd({ message: { stopReason: "toolUse" } }, ctx);
  state.pending = false;
  limit = true;
  reports.turnEnd({ message: { stopReason: "toolUse" } }, ctx);
  assert.equal(sent.length, 0, "not after an error, not behind other messages, not past a child's turn limit");
  limit = false;
  reports.turnEnd({ message: { stopReason: "toolUse" } }, ctx);
  assert.deepEqual(sent.pop()?.options, { deliverAs: "steer" });
  await delivered;

  const late = reports.deliver({ ...report, details: { sessionId: "c2" } }, ctx);
  reports.settled();
  assert.deepEqual(sent.pop()?.options, { triggerTurn: true, deliverAs: "followUp" });
  await late;
  assert.throws(() => reports.deliver({ ...report, customType: "other" }, ctx), /Invalid subagent report/);
});

test("a report the parent collected itself is withdrawn", async () => {
  const { pi, ctx, sent, state } = fakes();
  state.idle = false;
  const reports = new ParentReports(pi, () => false);
  const waiting = reports.deliver({ customType: "pi-web:subagent-notification", content: "R", details: { sessionId: "c1", completedAt: "t1" } }, ctx);
  reports.withdraw({ sessionId: "c1", completedAt: "t1" });
  await waiting;
  reports.turnEnd({ message: { stopReason: "stop" } }, ctx);
  reports.settled();
  assert.equal(sent.length, 0);
});
