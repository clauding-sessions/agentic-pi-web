import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { budgetReached, daysLeft, liveInvitations, parseBudget, parsePort, sortedDevices, usageSummary, verificationGroups, wireGuardSetupCommand } = await jiti.import("./remote.ts");

test("live invitations: a PC waiting for confirmation first, then open ones, newest first; settled ones are left out", () => {
  const at = (minute) => `2026-12-05T10:${String(minute).padStart(2, "0")}:00.000Z`;
  const invitations = [
    { id: "a", createdAt: at(1), expiresAt: at(11), state: "open" },
    { id: "b", createdAt: at(2), expiresAt: at(12), state: "open" },
    { id: "c", createdAt: at(0), expiresAt: at(10), state: "claimed", pending: { name: "Box", verification: "12345678", address: "10.0.0.2" } },
    { id: "d", createdAt: at(3), expiresAt: at(13), state: "paired" },
    { id: "e", createdAt: at(4), expiresAt: at(14), state: "expired" },
  ];
  assert.deepEqual(liveInvitations(invitations).map((i) => i.id), ["c", "b", "a"]);
});

test("PCs: connected first, then not connected, revoked last; by name within", () => {
  const device = (name, state, online) => ({ id: name, name, state, online });
  const sorted = sortedDevices([device("z", "active", false), device("y", "revoked", false), device("b", "active", true), device("a", "active", false)]);
  assert.deepEqual(sorted.map((d) => d.name), ["b", "a", "z", "y"]);
});

test("verification code in two groups; certificate days; ports", () => {
  assert.equal(verificationGroups("12345678"), "1234 5678");
  assert.equal(verificationGroups("abc"), "abc");
  const now = Date.parse("2026-12-05T00:00:00Z");
  assert.equal(daysLeft("2026-12-15T12:00:00Z", now), 10);
  assert.equal(daysLeft("2026-12-01T00:00:00Z", now), 0);
  assert.equal(daysLeft(null, now), null);
  assert.equal(daysLeft("soon", now), null);
  assert.equal(parsePort("0"), 0);
  assert.equal(parsePort(" 47100 "), 47100);
  for (const bad of ["", "-1", "65536", "1e3", "80a"]) assert.equal(parsePort(bad), null, bad);
});

test("the orchestrator's models this month: cost and requests, nothing when unused", () => {
  const usage = (requests, cost) => ({ requests, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost });
  const requests = (count) => `${count} requests`;
  assert.equal(usageSummary(usage(0, 0), requests), null);
  assert.equal(usageSummary(usage(3, 1.234), requests), "$1.23 · 3 requests");
  assert.equal(usageSummary(usage(1, 0.001), requests), "<$0.01 · 1 requests");
  assert.equal(usageSummary(usage(2, 0), requests), "$0.00 · 2 requests");
});

test("the PC's WireGuard setup command", () => {
  assert.equal(wireGuardSetupCommand("p2w-wg:abc"), "pi2web-runner wireguard setup p2w-wg:abc");
});

test("maintenance: what is behind this orchestrator, and whether the PC takes orders and updates itself", async () => {
  const { maintenanceState, installCommand, pairCommand } = await jiti.import("./remote.ts");
  const runner = (software, pi, maintenance, install) => ({ software, pi, rights: { sandbox: true, approvals: true, maintenance }, install });
  const offer = { runner: "0.1.0+aaaaaaaa", pi: "1.7.0" };
  const installed = { installed: true, service: true, failedUpdate: null };
  assert.deepEqual(maintenanceState(runner("0.1.0+aaaaaaaa", "1.7.0", true, installed), offer), { runnerBehind: false, piBehind: false, remote: true, runnerSelf: true });
  assert.deepEqual(maintenanceState(runner("0.0.9", "1.6.0", false, installed), offer), { runnerBehind: true, piBehind: true, remote: false, runnerSelf: false });
  // A runner before protocol 1.4 reports no install: it takes no orders.
  assert.equal(maintenanceState(runner("0.0.9", "1.7.0", true, null), offer).remote, false);
  assert.equal(maintenanceState(runner("0.0.9", "1.7.0", true, { ...installed, service: false }), offer).runnerSelf, false);
  assert.equal(maintenanceState(runner("x", null, true, installed), { runner: null, pi: null }).runnerBehind, false);
  assert.equal(installCommand("p2w-inv:abc"), "printf '%s\\n' 'p2w-inv:abc' | sh install-runner.sh --folder <folder>");
  assert.equal(pairCommand("p2w-inv:a'b"), "printf '%s\\n' 'p2w-inv:ab' | pi2web-runner pair --folder <folder>");
});

test("the monthly budget: empty is none, a positive amount with at most two decimals, reached once the month's cost is there", () => {
  assert.equal(parseBudget(" "), null);
  assert.equal(parseBudget("20"), 20);
  assert.equal(parseBudget("12,50"), 12.5);
  for (const bad of ["0", "-3", "1.234", "abc", "2000000"]) assert.equal(parseBudget(bad), undefined, bad);
  const month = (cost) => ({ usage: { month: { requests: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost }, total: {} } });
  assert.equal(budgetReached({ ...month(5), budget: null }), false);
  assert.equal(budgetReached({ ...month(4.99), budget: 5 }), false);
  assert.equal(budgetReached({ ...month(5), budget: 5 }), true);
});
