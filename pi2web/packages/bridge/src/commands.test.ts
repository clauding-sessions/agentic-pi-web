import assert from "node:assert/strict";
import { test } from "node:test";
import { CommandRunner } from "./commands.ts";
import type { ExtensionCommandContext } from "./pi-api.ts";

const names = () => [{ name: "pi2web-bridge" }];

function context(navigate: (targetId: string) => Promise<{ cancelled: boolean }>): { ctx: ExtensionCommandContext; moved: string[] } {
  const moved: string[] = [];
  const ctx = {
    navigateTree: async (targetId: string, options?: { summarize?: boolean }) => {
      moved.push(options?.summarize ? `${targetId} summarized` : targetId);
      return navigate(targetId);
    },
  } as unknown as ExtensionCommandContext;
  return { ctx, moved };
}

test("a prepared action runs once under its token, and its outcome is given once", async () => {
  const runner = new CommandRunner(names);
  const { ctx, moved } = context(async () => ({ cancelled: false }));
  const { token } = runner.prepare({ action: "navigate_tree", targetId: "a1b2c3d4" });
  assert.match(token, /^[0-9a-f]{32}$/);
  await runner.run(` ${token} `, ctx);
  await runner.run(token, ctx);
  assert.deepEqual(moved, ["a1b2c3d4"]);
  assert.deepEqual(runner.outcome({ token }), { status: "done", result: { cancelled: false } });
  assert.deepEqual(runner.outcome({ token }), { status: "unknown" });
  // With a summary of the branch left behind (T7.2/1).
  await runner.run(runner.prepare({ action: "navigate_tree", targetId: "a1b2c3d4", summarize: true }).token, ctx);
  assert.deepEqual(moved, ["a1b2c3d4", "a1b2c3d4 summarized"]);
});

test("the command typed by hand, or with a made-up token, does nothing", async () => {
  const runner = new CommandRunner(names);
  const { ctx, moved } = context(async () => ({ cancelled: false }));
  runner.prepare({ action: "navigate_tree", targetId: "a1b2c3d4" });
  for (const args of ["", "a1b2c3d4", "0".repeat(32)]) await runner.run(args, ctx);
  assert.deepEqual(moved, []);
  assert.throws(() => runner.outcome({ token: "../x" }), { code: "bad_request" });
});

test("pi's refusal is the outcome; unknown actions and entry ids are refused; tokens expire", async () => {
  const runner = new CommandRunner(names, 20);
  const { ctx } = context(async () => {
    throw new Error("Wait for the current response to finish before navigating the session tree.");
  });
  const { token } = runner.prepare({ action: "navigate_tree", targetId: "a1b2c3d4" });
  await runner.run(token, ctx);
  assert.deepEqual(runner.outcome({ token }), { status: "failed", message: "Wait for the current response to finish before navigating the session tree." });
  for (const params of [{ action: "fork", targetId: "a" }, { action: "navigate_tree", targetId: "a b" }, { action: "navigate_tree" }, { action: "navigate_tree", targetId: "a1b2c3d4", summarize: "yes" }, null]) {
    assert.throws(() => runner.prepare(params), { code: "bad_request" });
  }
  const stale = runner.prepare({ action: "navigate_tree", targetId: "a1b2c3d4" }).token;
  await new Promise((resolve) => setTimeout(resolve, 40));
  const { ctx: later, moved } = context(async () => ({ cancelled: false }));
  await runner.run(stale, later);
  assert.deepEqual(moved, []);
});

test("when another extension uses the command's name, nothing is prepared", () => {
  const runner = new CommandRunner(() => [{ name: "pi2web-bridge:1" }, { name: "pi2web-bridge:2" }]);
  assert.throws(() => runner.prepare({ action: "navigate_tree", targetId: "a1b2c3d4" }), { code: "unavailable" });
});
