import assert from "node:assert/strict";
import { test } from "node:test";
import { TREE_JOB_TTL_MS, TreeJobs, type TreeCommandContext } from "./tree.ts";

function recorder(result: () => Promise<{ cancelled: boolean }> = () => Promise.resolve({ cancelled: false })) {
  const moves: string[] = [];
  const ctx: TreeCommandContext = {
    navigateTree: (targetId) => {
      moves.push(targetId);
      return result();
    },
  };
  return { moves, ctx };
}

test("the command runs only an armed navigation, once", async () => {
  const jobs = new TreeJobs();
  const { moves, ctx } = recorder();
  await jobs.run("", ctx);
  await jobs.run("0".repeat(32), ctx);
  await jobs.run("../etc", ctx);
  assert.deepEqual(moves, [], "typed by hand it does nothing");
  const nonce = jobs.arm({ targetId: "a1" });
  assert.match(nonce, /^[0-9a-f]{32}$/);
  await jobs.run(` ${nonce} `, ctx);
  await jobs.run(nonce, ctx);
  assert.deepEqual(moves, ["a1"]);
  assert.deepEqual(jobs.outcome(nonce), { cancelled: false });
});

test("pi's refusal is the outcome, in one line; a cancel by an extension too", async () => {
  const jobs = new TreeJobs();
  const failing = recorder(() => Promise.reject(new Error("Wait for the current response to finish before navigating the session tree.\nstack")));
  const refused = jobs.arm({ targetId: "a1" });
  await jobs.run(refused, failing.ctx);
  assert.deepEqual(jobs.outcome(refused), { error: "Wait for the current response to finish before navigating the session tree." });
  const cancelled = jobs.arm({ targetId: "a1" });
  await jobs.run(cancelled, recorder(() => Promise.resolve({ cancelled: true })).ctx);
  assert.deepEqual(jobs.outcome(cancelled), { cancelled: true });
});

test("an armed navigation expires; only a few wait at once", async () => {
  let now = 0;
  const jobs = new TreeJobs(() => now);
  const { moves, ctx } = recorder();
  const stale = jobs.arm({ targetId: "a1" });
  now += TREE_JOB_TTL_MS + 1;
  await jobs.run(stale, ctx);
  assert.deepEqual(moves, []);
  assert.deepEqual(jobs.outcome(stale), { error: "pi did not run the navigation." });
  for (let i = 0; i < 8; i++) jobs.arm({ targetId: `e${i}` });
  assert.throws(() => jobs.arm({ targetId: "x" }), /Too many/);
  now += TREE_JOB_TTL_MS + 1;
  assert.doesNotThrow(() => jobs.arm({ targetId: "x" }), "expired ones are swept");
});
