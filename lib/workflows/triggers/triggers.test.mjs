import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// P2 (13-testing.md A2.1–A2.4): triggers, webhooks, credentials, sub-workflows, error workflows.
const jiti = createJiti(import.meta.url, { interopDefault: true });
const { createWorkflowService } = await jiti.import("../service.ts");
const { encryptCredential, decryptCredential, parseKey, keyIdOf } = await jiti.import("../credentials/store.ts");
const { maskSecrets, maskHeaders } = await jiti.import("../credentials/mask.ts");
const { rulePattern, ruleCron, planMissed, nextRun, scheduleItem } = await jiti.import("../nodes/schedule-trigger.ts");
const { ipAllowed, verifyHmac } = await jiti.import("../nodes/webhook.ts");
const { handleWebhook } = await jiti.import("./webhook-router.ts");
const { Scheduler } = await jiti.import("./scheduler.ts");
const { publishSessionEvent } = await jiti.import("./session-events.ts");
const { diffRefs } = await jiti.import("../nodes/pi-triggers.ts");

function setup(t, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-workflow-triggers-"));
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(agentDir, { recursive: true });
  const service = createWorkflowService({ agentDir, assertCwdAllowed: async () => {}, ...extra });
  t.after(async () => {
    await service.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, agentDir, service };
}

function connect(edges) {
  const connections = {};
  for (const [from, to, output = 0] of edges) {
    connections[from] ??= { main: [] };
    while (connections[from].main.length <= output) connections[from].main.push([]);
    connections[from].main[output].push({ node: to, type: "main", index: 0 });
  }
  return connections;
}

const node = (name, type, parameters = {}, extra = {}) => ({ id: name.replace(/\W/g, "_"), name, type, typeVersion: 1, position: [0, 0], parameters, ...extra });

function webhookRequest(url, init = {}) {
  return new Request(`http://localhost:30141${url}`, { ...init, headers: { host: "localhost:30141", ...(init.headers ?? {}) } });
}

async function waitFor(check, timeoutMs = 5000) {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// ------------------------------------------------------------------ credentials

test("credentials: AES-256-GCM with AAD id|type; a moved record does not decrypt", () => {
  const key = Buffer.alloc(32, 7);
  const blob = encryptCredential(key, "a", "httpHeaderAuth", { value: "s3cr3t-value" });
  assert.deepEqual(decryptCredential(key, "a", "httpHeaderAuth", blob), { value: "s3cr3t-value" });
  assert.throws(() => decryptCredential(key, "b", "httpHeaderAuth", blob));
  assert.throws(() => decryptCredential(Buffer.alloc(32, 8), "a", "httpHeaderAuth", blob));
  assert.ok(!blob.toString("utf8").includes("s3cr3t"));
  assert.equal(parseKey(key.toString("hex"))?.length, 32);
  assert.equal(parseKey(key.toString("base64"))?.length, 32);
  assert.equal(parseKey("short"), null);
  assert.equal(keyIdOf(key).length, 8);
});

test("credentials: the API never returns secrets; __secret__ keeps a value; key file 0600", (t) => {
  const { service, agentDir } = setup(t, { startTriggers: false });
  const created = service.credentials.create({ name: "Hook", type: "httpHeaderAuth", data: { name: "X-Token", value: "top-secret-1" } });
  assert.equal(fs.statSync(path.join(agentDir, "workflows.key")).mode & 0o777, 0o600);
  const masked = service.credentials.masked(created.id);
  assert.equal(masked.data.value, "__secret__");
  assert.equal(masked.data.name, "X-Token");
  service.credentials.update(created.id, { data: { name: "X-Other", value: "__secret__" } });
  assert.deepEqual(service.credentials.decrypt(created.id).data, { name: "X-Other", value: "top-secret-1" });
  const row = service.db.prepare("SELECT data_encrypted FROM credentials").get();
  assert.ok(!Buffer.from(row.data_encrypted).toString("utf8").includes("top-secret"));
  assert.throws(() => service.credentials.create({ name: "Hook", type: "httpHeaderAuth", data: {} }), /exists/);
  assert.equal(service.credentials.keyStatus(), "ok");
});

test("credentials: a lost key is never replaced while records exist", (t) => {
  const { service, agentDir } = setup(t, { startTriggers: false });
  service.credentials.create({ name: "A", type: "httpBasicAuth", data: { user: "u", password: "password-1" } });
  fs.rmSync(path.join(agentDir, "workflows.key"));
  const fresh = createWorkflowService({ agentDir, startTriggers: false });
  t.after(() => fresh.close());
  assert.equal(fresh.credentials.keyStatus(), "missing");
  assert.throws(() => fresh.credentials.create({ name: "B", type: "httpBasicAuth", data: {} }), /missing/);
  assert.ok(!fs.existsSync(path.join(agentDir, "workflows.key")));
});

test("masking replaces secrets and sensitive headers", () => {
  assert.deepEqual(maskSecrets({ a: ["x top-secret-1 y"], b: 2 }, ["top-secret-1", "abc"]), { a: ["x *** y"], b: 2 });
  assert.deepEqual(maskHeaders({ Authorization: "Bearer x", cookie: "c", "x-hub-signature-256": "sha256=1", accept: "*/*" }, ["X-Hub-Signature-256"]),
    { Authorization: "***", cookie: "***", "x-hub-signature-256": "***", accept: "*/*" });
});

// ------------------------------------------------------------------ schedule

test("schedule rules become croner patterns", () => {
  assert.equal(rulePattern({ interval: "seconds", secondsInterval: 5 }), "*/10 * * * * *");
  assert.equal(rulePattern({ interval: "minutes", minutesInterval: 15 }), "0 */15 * * * *");
  assert.equal(rulePattern({ interval: "days", triggerAtHour: 9, triggerAtMinute: 30 }), "0 30 9 * * *");
  assert.equal(rulePattern({ interval: "weeks", triggerAtDay: [5, 1], triggerAtHour: 8 }), "0 0 8 * * 1,5");
  assert.equal(rulePattern({ interval: "months", triggerAtDayOfMonth: 31, triggerAtHour: 6 }), "0 0 6 L * *");
  assert.equal(rulePattern({ interval: "cron", expression: "0 9 * * 1-5" }), "0 0 9 * * 1-5");
  assert.throws(() => rulePattern({ interval: "cron", expression: "* *" }), /5 or 6/);
});

test("schedule: runs in the workflow's time zone, DST gap runs once at the first valid minute", () => {
  const rule = { interval: "days", triggerAtHour: 2, triggerAtMinute: 30 };
  const cron = ruleCron(rule, "Europe/Berlin");
  // 2026-03-29 02:30 does not exist in Berlin (clocks jump 02:00 → 03:00).
  const next = nextRun(rule, cron, new Date("2026-03-28T12:00:00Z"), "Europe/Berlin");
  assert.equal(next.toISOString(), "2026-03-29T01:30:00.000Z");
  const daily = { interval: "days", triggerAtHour: 9, triggerAtMinute: 0 };
  assert.equal(nextRun(daily, ruleCron(daily, "Europe/Berlin"), new Date("2026-06-01T00:00:00Z"), "Europe/Berlin").toISOString(), "2026-06-01T07:00:00.000Z");
  const item = scheduleItem(new Date("2026-06-01T07:00:00Z"), "Europe/Berlin");
  assert.equal(item.json.Hour, "09");
  assert.equal(item.json["Day of week"], "Monday");
});

test("schedule: missed runs per policy, never older than 7 days", () => {
  const rule = { interval: "hours", hoursInterval: 1, triggerAtMinute: 0 };
  const cron = ruleCron(rule, "UTC");
  const now = new Date("2026-06-01T12:30:00Z");
  const from = new Date("2026-06-01T08:00:00Z");
  assert.deepEqual(planMissed(rule, cron, from, now, "UTC", "skip", 10), { runs: [], missed: 5 });
  const once = planMissed(rule, cron, from, now, "UTC", "runOnce", 10);
  assert.equal(once.missed, 5);
  assert.deepEqual(once.runs.map((date) => date.toISOString()), ["2026-06-01T08:00:00.000Z"]);
  assert.equal(planMissed(rule, cron, from, now, "UTC", "runAll", 3).runs.length, 3);
  const old = planMissed(rule, cron, new Date("2026-05-01T00:00:00Z"), now, "UTC", "runAll", 1000);
  assert.ok(old.missed <= 7 * 24 + 1);
});

test("scheduler: one timer, late wakes still run, owners can be removed", async () => {
  let now = 1000;
  const scheduler = new Scheduler(() => now);
  const fired = [];
  scheduler.add("w:a", new Date(5000), () => fired.push("a"));
  scheduler.add("w:b", new Date(2000), () => fired.push("b"));
  scheduler.add("x:c", new Date(3000), () => fired.push("c"));
  assert.equal(scheduler.nextAt(), 2000);
  scheduler.removeOwner("x");
  now = 6000;
  scheduler.wake();
  assert.deepEqual(fired, ["b", "a"]);
  scheduler.stop();
});

test("schedule trigger: a restart catches up one missed run (runOnce) with customData.missed", async (t) => {
  const { service } = setup(t);
  await service.started;
  const workflow = service.store.create({
    name: "Hourly",
    nodes: [node("Every hour", "pi.scheduleTrigger", { rules: { rule: [{ interval: "hours", hoursInterval: 1, triggerAtMinute: 0 }] } }), node("Done", "core.noOp")],
    connections: connect([["Every hour", "Done"]]),
    settings: { timezone: "UTC" },
  });
  // Pretend the trigger was due three hours ago (Pi Web was down).
  const due = new Date(Date.now() - 3 * 60 * 60 * 1000);
  due.setUTCMinutes(0, 0, 0);
  const { rulePattern: pattern } = await jiti.import("../nodes/schedule-trigger.ts");
  service.triggers.triggerState.set(workflow.id, "Every_hour", { cursor: { rules: [{ pattern: pattern({ interval: "hours", hoursInterval: 1, triggerAtMinute: 0 }), timezone: "UTC", nextDueAt: due.toISOString() }] } });
  service.db.prepare("UPDATE workflow_index SET active = 1 WHERE id = ?").run(workflow.id);
  // Activation reads the stored cursor like a restart does.
  await service.triggers.activate(workflow.id);
  const executions = await waitFor(() => {
    const page = service.executions.list({ workflowId: workflow.id });
    return page.items.length ? page.items : undefined;
  });
  assert.equal(executions.length, 1);
  assert.equal(executions[0].mode, "trigger");
  await waitFor(() => service.executions.get(executions[0].id)?.status === "success");
  assert.ok(Number(service.executions.get(executions[0].id).customData?.missed) >= 3);
  const activation = service.triggers.activation(workflow.id);
  assert.equal(activation.active, true);
  assert.ok(Date.parse(activation.nextRunAt) > Date.now());
});

// ------------------------------------------------------------------ activation

test("activation: manual-only workflows are refused, issues block, all or nothing", async (t) => {
  const { service } = setup(t);
  await service.started;
  const manual = service.store.create({ name: "Manual", nodes: [node("Start", "pi.manualTrigger")] });
  await assert.rejects(service.triggers.activate(manual.id), (error) => error.code === "activation_failed" && /Manual Trigger/.test(error.message));
  assert.equal(service.store.get(manual.id).active, false);

  const broken = service.store.create({
    name: "Broken",
    nodes: [node("Hook", "pi.webhook", { path: "ok" }), node("Files", "pi.fileTrigger", { path: "relative/path" })],
  });
  await assert.rejects(service.triggers.activate(broken.id), (error) => error.code === "activation_failed");
  assert.equal(service.triggers.isActive(broken.id), false);
  assert.equal(service.triggers.findWebhook("production", "POST", "ok").status, 404);
});

test("activation: webhook paths are unique across active workflows", async (t) => {
  const { service } = setup(t);
  await service.started;
  const first = service.store.create({ name: "A", nodes: [node("Hook", "pi.webhook", { path: "orders" })] });
  const second = service.store.create({ name: "B", nodes: [node("Hook", "pi.webhook", { path: "orders" })] });
  await service.triggers.activate(first.id);
  await assert.rejects(service.triggers.activate(second.id), (error) => error.details.issues.some((issue) => issue.code === "webhook_path_conflict"));
});

test("saving an active workflow re-activates it; a broken save keeps the old version", async (t) => {
  const { service } = setup(t);
  await service.started;
  const workflow = service.store.create({ name: "Hook", nodes: [node("Hook", "pi.webhook", { path: "v1" })] });
  await service.triggers.activate(workflow.id);
  const current = service.store.get(workflow.id);
  const saved = service.store.save({ ...current, nodes: [node("Hook", "pi.webhook", { path: "v2" })] }, current.versionId);
  await service.triggers.onSaved(saved);
  assert.equal(service.triggers.findWebhook("production", "POST", "v2").route.node.name, "Hook");
  assert.equal(service.triggers.findWebhook("production", "POST", "v1").status, 404);
  const broken = service.store.save({ ...saved, nodes: [node("Hook", "pi.webhook", { path: "v3", authentication: "headerAuth" })] }, saved.versionId);
  const state = await service.triggers.onSaved(broken);
  assert.match(state.error, /credential/);
  assert.ok("route" in service.triggers.findWebhook("production", "POST", "v2"));
  await service.triggers.deactivate(workflow.id);
  assert.equal(service.store.get(workflow.id).active, false);
  assert.equal(service.triggers.findWebhook("production", "POST", "v2").status, 404);
});

test("a second process on the same agent dir is passive and takes over after the first", async (t) => {
  const { service, agentDir } = setup(t);
  await service.started;
  assert.equal(service.triggers.status, "ready");
  const second = createWorkflowService({ agentDir });
  await second.started;
  assert.equal(second.triggers.status, "passive");
  assert.equal(second.triggers.lockOwnerPid, process.pid);
  await assert.rejects(second.triggers.activate("x"), (error) => error.code === "manager_passive");
  await second.close();
});

// ------------------------------------------------------------------ webhooks

function hookWorkflow(service, parameters, extraNodes = [], edges = [], credentials) {
  return service.store.create({
    name: "Hook flow",
    nodes: [node("Hook", "pi.webhook", parameters, credentials ? { credentials } : {}), ...extraNodes],
    connections: connect(edges),
  });
}

test("webhook: onReceived answers at once, the item carries body, query, params, masked headers", async (t) => {
  const { service } = setup(t);
  await service.started;
  const workflow = hookWorkflow(service, { path: "orders/:id", httpMethod: ["POST"] }, [node("Done", "core.noOp")], [["Hook", "Done"]]);
  await service.triggers.activate(workflow.id);
  const response = await handleWebhook(service, webhookRequest("/webhook/orders/42?x=1", {
    method: "POST", body: JSON.stringify({ a: 1 }), headers: { "content-type": "application/json", authorization: "Bearer token-123" },
  }), "production", ["orders", "42"]);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.message, "Workflow was started");
  await waitFor(() => service.executions.get(body.executionId)?.status === "success");
  const data = service.executions.getData(body.executionId);
  const item = data.runData.Hook[0].data.main[0][0].json;
  assert.deepEqual(item.body, { a: 1 });
  assert.deepEqual(item.params, { id: "42" });
  assert.deepEqual(item.query, { x: "1" });
  assert.equal(item.headers.authorization, "***");
  assert.equal(service.executions.get(body.executionId).mode, "webhook");
  assert.equal((await handleWebhook(service, webhookRequest("/webhook/orders/42", { method: "GET" }), "production", ["orders", "42"])).status, 405);
  assert.equal((await handleWebhook(service, webhookRequest("/webhook/nope", { method: "POST" }), "production", ["nope"])).status, 404);
});

test("webhook: HMAC (GitHub preset) over the raw body; the secret never reaches run data", async (t) => {
  const { service } = setup(t);
  await service.started;
  const credential = service.credentials.create({ name: "GitHub", type: "hmacAuth", data: { preset: "github", secret: "hook-secret-42" } });
  const workflow = hookWorkflow(service, { path: "gh", authentication: "hmac", responseMode: "lastNode" },
    [node("Echo", "core.set", { mode: "manual", assignments: { assignments: [{ id: "1", name: "secret", value: "=hook-secret-42", type: "string" }] } })],
    [["Hook", "Echo"]], { hmacAuth: { id: credential.id, name: "GitHub" } });
  await service.triggers.activate(workflow.id);
  const raw = JSON.stringify({ ref: "refs/heads/main" });
  const signature = `sha256=${createHmac("sha256", "hook-secret-42").update(raw).digest("hex")}`;
  const bad = await handleWebhook(service, webhookRequest("/webhook/gh", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=00" } }), "production", ["gh"]);
  assert.equal(bad.status, 403);
  const missing = await handleWebhook(service, webhookRequest("/webhook/gh", { method: "POST", body: raw }), "production", ["gh"]);
  assert.equal(missing.status, 401);
  const ok = await handleWebhook(service, webhookRequest("/webhook/gh", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-hub-signature-256": signature } }), "production", ["gh"]);
  assert.equal(ok.status, 200);
  const executionId = ok.headers.get("x-pi-execution-id");
  await waitFor(() => service.executions.get(executionId)?.status === "success");
  const data = service.executions.getData(executionId);
  const stored = JSON.stringify({ runData: data.runData, triggerPayload: data.triggerPayload });
  assert.equal(data.runData.Echo[0].data.main[0][0].json.secret, "***");
  assert.ok(!stored.includes("hook-secret-42"), "secret leaked into run data");
  assert.ok(!stored.includes(signature), "signature header kept");
});

test("webhook: Stripe signatures need a fresh timestamp", () => {
  const raw = Buffer.from("{}");
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", "whsec_abcdef").update(`${t}.`).update(raw).digest("hex");
  assert.ok("header" in verifyHmac({ preset: "stripe", secret: "whsec_abcdef" }, { headers: { "stripe-signature": `t=${t},v1=${v1}` }, rawBody: raw }));
  assert.ok("reject" in verifyHmac({ preset: "stripe", secret: "whsec_abcdef" }, { headers: { "stripe-signature": `t=${t - 600},v1=${v1}` }, rawBody: raw }));
});

test("webhook: lastNode and responseNode answer with workflow data; no response node → 500", async (t) => {
  const { service } = setup(t);
  await service.started;
  const last = hookWorkflow(service, { path: "last", responseMode: "lastNode", responseData: "allEntries" },
    [node("Set", "core.set", { mode: "manual", assignments: { assignments: [{ id: "1", name: "answer", value: "=42", type: "number" }] } })], [["Hook", "Set"]]);
  await service.triggers.activate(last.id);
  const lastResponse = await handleWebhook(service, webhookRequest("/webhook/last", { method: "POST" }), "production", ["last"]);
  assert.deepEqual(await lastResponse.json(), [{ answer: 42 }]);

  const viaNode = service.store.create({
    name: "Respond",
    nodes: [node("Hook", "pi.webhook", { path: "node", responseMode: "responseNode" }), node("Respond", "core.respondToWebhook", { respondWith: "json", responseBody: "={{ { ok: true, n: 1 } }}", options: { responseCode: 201 } })],
    connections: connect([["Hook", "Respond"]]),
  });
  await service.triggers.activate(viaNode.id);
  const nodeResponse = await handleWebhook(service, webhookRequest("/webhook/node", { method: "POST" }), "production", ["node"]);
  assert.equal(nodeResponse.status, 201);
  assert.deepEqual(await nodeResponse.json(), { ok: true, n: 1 });

  const none = hookWorkflow(service, { path: "none", responseMode: "responseNode" }, [node("Done", "core.noOp")], [["Hook", "Done"]]);
  await service.triggers.activate(none.id);
  const noneResponse = await handleWebhook(service, webhookRequest("/webhook/none", { method: "POST" }), "production", ["none"]);
  assert.equal(noneResponse.status, 500);
  assert.equal((await noneResponse.json()).code, "no_response_node");
});

test("webhook: header auth, rate limit, dedupe, IP list, body limit", async (t) => {
  const { service } = setup(t);
  await service.started;
  const credential = service.credentials.create({ name: "Token", type: "httpHeaderAuth", data: { name: "X-Token", value: "token-value-1" } });
  const workflow = hookWorkflow(service, { path: "guarded", authentication: "headerAuth", options: { rateLimitPerMinute: 4, maxBodyBytes: 2048 } }, [], [], { httpHeaderAuth: { id: credential.id, name: "Token" } });
  await service.triggers.activate(workflow.id);
  const call = (headers = {}, body) => handleWebhook(service, webhookRequest("/webhook/guarded", { method: "POST", headers, body }), "production", ["guarded"]);
  assert.equal((await call()).status, 401);
  assert.equal((await call({ "x-token": "wrong" })).status, 403);
  const first = await call({ "x-token": "token-value-1", "idempotency-key": "k1" });
  assert.equal(first.status, 200);
  const duplicate = await call({ "x-token": "token-value-1", "idempotency-key": "k1" });
  assert.deepEqual(await duplicate.json(), { deduplicated: true, executionId: first.headers.get("x-pi-execution-id") });
  const limited = await call({ "x-token": "token-value-1" });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);

  const big = hookWorkflow(service, { path: "big", options: { maxBodyBytes: 1024, ipWhitelist: "10.0.0.0/8" } });
  await service.triggers.activate(big.id);
  const fromOutside = await handleWebhook(service, webhookRequest("/webhook/big", { method: "POST", headers: { "x-forwarded-for": "8.8.8.8" } }), "production", ["big"]);
  assert.equal(fromOutside.status, 403);
  const tooBig = await handleWebhook(service, webhookRequest("/webhook/big", { method: "POST", headers: { "x-forwarded-for": "10.1.2.3" }, body: "x".repeat(4096) }), "production", ["big"]);
  assert.equal(tooBig.status, 413);
});

test("ip allow-list matches IPv4 and IPv6 CIDRs", () => {
  assert.ok(ipAllowed("10.1.2.3", ["10.0.0.0/8"]));
  assert.ok(!ipAllowed("11.1.2.3", ["10.0.0.0/8"]));
  assert.ok(ipAllowed("::ffff:192.168.1.5", ["192.168.1.5"]));
  assert.ok(ipAllowed("2001:db8::1", ["2001:db8::/32"]));
  assert.ok(!ipAllowed("2001:db9::1", ["2001:db8::/32"]));
});

test("test webhook: registered for the editor state, one call, then gone; runs manual", async (t) => {
  const { service } = setup(t);
  await service.started;
  const workflow = hookWorkflow(service, { path: "try" });
  assert.equal((await handleWebhook(service, webhookRequest("/webhook-test/try", { method: "POST" }), "test", ["try"])).status, 404);
  const listener = service.triggers.registerTestWebhook(workflow, "Hook");
  assert.equal(listener.path, "try");
  const response = await handleWebhook(service, webhookRequest("/webhook-test/try", { method: "POST" }), "test", ["try"]);
  assert.equal(response.status, 200);
  const { executionId } = await response.json();
  assert.equal(service.executions.get(executionId).mode, "manual");
  assert.equal((await handleWebhook(service, webhookRequest("/webhook-test/try", { method: "POST" }), "test", ["try"])).status, 404);
});

// ------------------------------------------------------------------ flow

test("execute workflow: integrated child with mapped fields, output of its last node; depth and caller policy", async (t) => {
  const { service } = setup(t);
  await service.started;
  const child = service.store.create({
    name: "Child",
    nodes: [
      node("Called", "pi.executeWorkflowTrigger", { inputSource: "fields", fields: { values: [{ name: "n", type: "number" }] } }),
      node("Double", "core.set", { mode: "manual", assignments: { assignments: [{ id: "1", name: "double", value: "={{ $json.n * 2 }}", type: "number" }] } }),
    ],
    connections: connect([["Called", "Double"]]),
  });
  const parent = service.store.create({
    name: "Parent",
    nodes: [
      node("Start", "pi.manualTrigger"),
      node("Input", "core.set", { mode: "manual", assignments: { assignments: [{ id: "1", name: "n", value: "21", type: "string" }] } }),
      node("Call", "core.executeWorkflow", { workflowId: child.id }),
    ],
    connections: connect([["Start", "Input"], ["Input", "Call"]]),
  });
  const run = service.run({ workflow: parent, mode: "manual" });
  const summary = await run.done;
  assert.equal(summary.status, "success", summary.errorMessage);
  const output = service.executions.getData(run.executionId).runData.Call[0].data.main[0];
  assert.equal(output[0].json.double, 42);
  const children = service.executions.list({ workflowId: child.id }).items;
  assert.equal(children[0].mode, "integrated");
  assert.equal(children[0].parentExecutionId, run.executionId);

  const blocked = service.store.save({ ...service.store.get(child.id), settings: { callerPolicy: "none" } }, service.store.get(child.id).versionId);
  assert.ok(blocked);
  const refused = await service.run({ workflow: parent, mode: "manual" }).done;
  assert.equal(refused.status, "error");
  assert.match(refused.errorMessage, /may not be called/);

  const loop = service.store.create({ name: "Loop", nodes: [node("Called", "pi.executeWorkflowTrigger"), node("Again", "core.executeWorkflow")], connections: connect([["Called", "Again"]]) });
  const self = service.store.save({ ...loop, nodes: [node("Called", "pi.executeWorkflowTrigger"), node("Again", "core.executeWorkflow", { workflowId: loop.id })] }, loop.versionId);
  const deep = await service.run({ workflow: self, mode: "manual", triggerNode: "Called" }).done;
  assert.equal(deep.status, "error");
  assert.match(deep.errorMessage, /nest/);
});

test("error workflow: a failed trigger execution starts it once with the error item; manual runs do not", async (t) => {
  const { service } = setup(t);
  await service.started;
  const handler = service.store.create({ name: "On error", nodes: [node("Error", "pi.errorTrigger"), node("Log", "core.noOp")], connections: connect([["Error", "Log"]]) });
  const failing = service.store.create({
    name: "Failing",
    nodes: [node("Hook", "pi.webhook", { path: "fail" }), node("Stop", "core.stopAndError", { errorMessage: "boom" })],
    connections: connect([["Hook", "Stop"]]),
    settings: { errorWorkflow: handler.id, notify: "never" },
  });
  const manual = await service.run({ workflow: failing, mode: "manual" }).done;
  assert.equal(manual.status, "error");
  assert.equal(service.executions.list({ workflowId: handler.id }).items.length, 0);
  const triggered = await service.run({ workflow: failing, mode: "trigger", triggerNode: "Hook", triggerItems: [{ json: {} }] }).done;
  assert.equal(triggered.status, "error");
  const handled = await waitFor(() => service.executions.list({ workflowId: handler.id }).items[0]);
  assert.equal(handled.mode, "error");
  await waitFor(() => service.executions.get(handled.id)?.status === "success");
  const item = service.executions.getData(handled.id).runData.Error[0].data.main[0][0].json;
  assert.equal(item.execution.id, triggered.id);
  assert.equal(item.execution.error.message, "boom");
  assert.equal(item.workflow.name, "Failing");
});

test("credentials used by a node are masked in its run data", async (t) => {
  const { service } = setup(t);
  await service.started;
  const credential = service.credentials.create({ name: "Basic", type: "httpBasicAuth", data: { user: "me", password: "pass-word-9" } });
  const probe = {
    apiVersion: 1, name: "probe", displayName: "Probe", description: "", icon: "x", group: ["core"], versions: [1], defaultVersion: 1,
    inputs: [{ type: "main" }], outputs: [{ type: "main" }], properties: [], credentials: [{ name: "httpBasicAuth", required: true }],
    async execute(ctx) {
      const data = await ctx.getCredentials("httpBasicAuth");
      return [[{ json: { leaked: `the password is ${data.password}` } }]];
    },
  };
  service.registry.register(probe, { namespace: "test", source: "plugin" });
  const workflow = service.store.create({
    name: "Probe",
    nodes: [node("Start", "pi.manualTrigger"), node("Probe", "test.probe", {}, { credentials: { httpBasicAuth: { id: credential.id, name: "Basic" } } })],
    connections: connect([["Start", "Probe"]]),
  });
  const run = service.run({ workflow, mode: "manual" });
  assert.equal((await run.done).status, "success");
  assert.equal(service.executions.getData(run.executionId).runData.Probe[0].data.main[0][0].json.leaked, "the password is ***");
  assert.ok(service.validate({ ...workflow, nodes: [workflow.nodes[0], { ...workflow.nodes[1], credentials: {} }] }).some((issue) => issue.code === "missing_credential"));
});

// ------------------------------------------------------------------ session, file, git

test("session trigger: run finished events start executions; workflow sessions are skipped", async (t) => {
  const { service, root } = setup(t);
  await service.started;
  const workflow = service.store.create({ name: "Sessions", nodes: [node("Session", "pi.sessionTrigger", { events: ["runFinished", "costThreshold"], costThresholdUsd: 0.5 })] });
  await service.triggers.activate(workflow.id);
  const plain = path.join(root, "plain.jsonl");
  fs.writeFileSync(plain, `${JSON.stringify({ type: "session", id: "s1", cwd: root })}\n`);
  const workflowSession = path.join(root, "wf.jsonl");
  fs.writeFileSync(workflowSession, `${JSON.stringify({ type: "session", id: "s2", cwd: root })}\n${JSON.stringify({ type: "custom", customType: "pi-web:workflow-run", data: {} })}\n`);
  const event = (sessionId, sessionPath, costUsd) => ({ event: "runFinished", sessionId, sessionPath, cwd: root, costUsd, tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, at: new Date().toISOString() });
  publishSessionEvent(event("s2", workflowSession, 1));
  publishSessionEvent(event("s1", plain, 1));
  const items = await waitFor(() => {
    const list = service.executions.list({ workflowId: workflow.id }).items;
    return list.length >= 2 ? list : undefined;
  });
  assert.equal(items.length, 2);
  publishSessionEvent(event("s1", plain, 2));
  await new Promise((resolve) => setTimeout(resolve, 100));
  // A second run of s1 finishes again, but the cost threshold fired once for it.
  assert.equal(service.executions.list({ workflowId: workflow.id }).items.length, 3);
});

test("file trigger: added files below the folder start one execution per debounce batch", async (t) => {
  const { service, root } = setup(t);
  await service.started;
  const watched = path.join(root, "inbox");
  fs.mkdirSync(path.join(watched, "node_modules"), { recursive: true });
  const workflow = service.store.create({ name: "Files", nodes: [node("Files", "pi.fileTrigger", { path: watched, glob: "**/*.md", debounceMs: 100, batch: true })] });
  await service.triggers.activate(workflow.id);
  fs.writeFileSync(path.join(watched, "a.md"), "a");
  fs.writeFileSync(path.join(watched, "b.txt"), "b");
  fs.writeFileSync(path.join(watched, "node_modules", "c.md"), "c");
  const execution = await waitFor(() => service.executions.list({ workflowId: workflow.id }).items[0]);
  await waitFor(() => service.executions.get(execution.id)?.status === "success");
  const items = service.executions.getData(execution.id).runData.Files[0].data.main[0];
  assert.deepEqual(items.map((item) => [item.json.event, item.json.relativePath]), [["add", "a.md"]]);
});

test("git trigger: the first poll records the cursor; new commits, branches and tags are reported", async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-git-trigger-"));
  try {
    const run = (...args) => execFileSync("git", ["-C", repo, ...args], { env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@x", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@x" } }).toString().trim();
    run("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(repo, "a.txt"), "1");
    run("add", ".");
    run("commit", "-qm", "first");
    const refs = () => Object.fromEntries(run("for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/tags").split("\n").map((line) => line.split(" ")));
    const before = refs();
    fs.writeFileSync(path.join(repo, "b.txt"), "2");
    run("add", ".");
    run("commit", "-qm", "second");
    run("branch", "feature");
    run("tag", "v1");
    const { items } = await diffRefs(repo, before, refs(), { source: "local", remote: "origin", branches: "**", events: new Set(["newCommit", "newBranch", "newTag"]) });
    const summary = items.map((item) => [item.json.event, item.json.branch ?? item.json.tag, item.json.message ?? ""]).sort();
    assert.deepEqual(summary, [["newBranch", "feature", ""], ["newCommit", "main", "second"], ["newTag", "v1", ""]]);
    assert.deepEqual(items.find((item) => item.json.event === "newCommit").json.files, ["b.txt"]);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("expression preview evaluates against the editor's run data and pin data", async () => {
  const { WorkflowRunner } = await jiti.import("../engine/runner.ts");
  const { createBuiltinRegistry } = await jiti.import("../nodes/index.ts");
  const { buildWorkflowFile } = await jiti.import("../schema.ts");
  const workflow = buildWorkflowFile({
    name: "Preview",
    nodes: [node("Hook", "pi.webhook"), node("Set", "core.set"), node("Next", "core.noOp")],
    connections: connect([["Hook", "Set"], ["Set", "Next"]]),
    pinData: { Hook: [{ json: { body: { name: "Ada" } } }] },
  });
  const runner = new WorkflowRunner({ executionId: "preview", workflow, mode: "manual", registry: createBuiltinRegistry(), pinData: workflow.pinData });
  const runData = { Set: [{ startTime: 0, executionTime: 1, executionStatus: "success", source: [{ previousNode: "Hook" }], data: { main: [[{ json: { city: "London" }, pairedItem: { item: 0 } }]] } }] };
  assert.equal(runner.previewExpression("Next", "={{ $json.city }}", runData), "London");
  assert.equal(runner.previewExpression("Next", "={{ $('Hook').item.json.body.name }}", runData), "Ada");
  assert.equal(runner.previewExpression("Set", "={{ $json.body.name.toUpperCase() }}", {}), "ADA");
});

test("12 §2.5: without a password on an exposed host, writing agents cannot be activated", async () => {
  const { unsafeExposureIssues, unprotectedHost } = await jiti.import("./manager.ts");
  const workflow = { nodes: [
    { name: "Writer", type: "pi.agent", parameters: { tools: "configured" } },
    { name: "Reader", type: "pi.agent", parameters: { tools: "read-only" } },
    { name: "Custom", type: "pi.agent", parameters: { tools: "custom", toolList: "read, Bash" } },
  ] };
  const exposed = { PI_WEB_HOSTNAME: "0.0.0.0" };
  assert.equal(unprotectedHost(exposed), "0.0.0.0");
  assert.deepEqual(unsafeExposureIssues(workflow, exposed).map((issue) => issue.nodeName), ["Writer", "Custom"]);
  assert.equal(unprotectedHost({ ...exposed, PI_WEB_PASSWORD: "secret" }), undefined);
  assert.deepEqual(unsafeExposureIssues(workflow, { ...exposed, PI_WEB_PASSWORD: "secret" }), []);
  assert.deepEqual(unsafeExposureIssues(workflow, { ...exposed, PI_WEB_ALLOW_UNPROTECTED_ACTIVATION: "1" }), []);
  assert.equal(unprotectedHost({ PI_WEB_HOSTNAME: "127.0.0.1" }), undefined);
  assert.equal(unprotectedHost({}), undefined);
});
