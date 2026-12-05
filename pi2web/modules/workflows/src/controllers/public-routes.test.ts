/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// W1 (T9.4): webhooks, forms, chats and resumes answer on the public listener, never on the admin port.
import assert from "node:assert/strict";
import { test } from "node:test";
import { segmentsAfter } from "./public-routes.ts";
import { workflowsApp } from "../test-support.ts";

const node = (id: string, name: string, type: string, parameters: Record<string, unknown> = {}, x = 0) =>
  ({ id, name, type, typeVersion: 1, position: [x, 0], parameters });
const link = (from: string, to: string) => ({ [from]: { main: [[{ node: to, type: "main", index: 0 }]] } });

async function create(call: (path: string, body?: unknown, method?: string) => Response | Promise<Response>, workflow: unknown): Promise<any> {
  const res = await call("/api/workflows", { workflow });
  assert.equal(res.status, 201, await res.clone().text());
  return ((await res.json()) as any).workflow;
}

test("a production webhook, a form and a chat answer on the public listener only", async (t) => {
  const { call, raw, publicRaw } = await workflowsApp(t);
  const saved = await create(call, {
    name: "Public",
    nodes: [
      node("w", "Hook", "pi.webhook", { path: "hello", httpMethod: "POST" }),
      node("s", "Set", "core.set", {}, 200),
      node("f", "Form", "pi.formTrigger", { path: "contact", formTitle: "Contact" }, 0),
      node("c", "Chat", "pi.chatTrigger", {}, 0),
    ],
    connections: link("Hook", "Set"),
  });
  const id = saved.id;
  const chatPath = `/chat/${saved.nodes.find((n: any) => n.name === "Chat").webhookId ?? "c"}`;
  const activated = await call(`/api/workflows/${id}/activate`, { active: true });
  assert.equal(activated.status, 200, await activated.clone().text());

  const hook = await publicRaw("/webhook/hello", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(hook.status, 200, await hook.clone().text());
  const form = await publicRaw("/form/contact");
  assert.equal(form.status, 200);
  assert.match(form.headers.get("content-type") ?? "", /text\/html/);
  assert.match(await form.text(), /Contact/);
  const chat = await publicRaw(chatPath);
  assert.equal(chat.status, 200, await chat.clone().text());

  // The same paths on the admin port reach no workflow.
  const onAdmin = await raw("/webhook/hello", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(onAdmin.status, 404);
  for (const path of ["/form/contact", chatPath]) {
    const res = await raw(path, { method: "POST", body: "x" });
    assert.equal(res.status, 404, path);
  }
  // Unknown and undecodable paths are plain 404s.
  assert.equal((await publicRaw("/webhook/nope", { method: "POST", body: "" })).status, 404);
  assert.equal((await publicRaw("/webhook/%E0%A4%A", { method: "POST", body: "" })).status, 404);
  assert.equal((await publicRaw("/api/workflows")).status, 404);
  assert.equal((await publicRaw(`/api/workflows/${id}`, { method: "DELETE" })).status, 404);
});

test("a test webhook listens on the public listener; a Wait resumes there with its one-time token", async (t) => {
  const { call, publicRaw } = await workflowsApp(t);
  const { id } = await create(call, {
    name: "Test hook",
    nodes: [node("w", "Hook", "pi.webhook", { path: "try", httpMethod: "POST" }), node("s", "Set", "core.set", {}, 200)],
    connections: link("Hook", "Set"),
  });
  const listen = await call(`/api/workflows/${id}/test-webhook`, { nodeName: "Hook" });
  assert.equal(listen.status, 200, await listen.clone().text());
  // Without a running public listener (this test app) the link has no host; the path is the public one.
  assert.equal(((await listen.json()) as any).testUrl, "/webhook-test/try");
  const hook = await publicRaw("/webhook-test/try", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(hook.status, 200, await hook.clone().text());

  const { id: waitId } = await create(call, {
    name: "Wait",
    nodes: [
      node("m", "Start", "pi.manualTrigger"),
      node("u", "Url", "core.set", { mode: "manual", assignments: { assignments: [{ id: "u", name: "resumeUrl", type: "string", value: "={{ $execution.resumeUrl }}" }] } }, 200),
      node("w", "Wait", "core.wait", { resume: "webhook", httpMethod: "POST", responseMode: "onReceived" }, 400),
    ],
    connections: { ...link("Start", "Url"), ...link("Url", "Wait") },
  });
  const started = await call(`/api/workflows/${waitId}/run`, {});
  assert.equal(started.status, 202, await started.clone().text());
  const { executionId } = (await started.json()) as any;
  let url: string | undefined;
  for (let i = 0; i < 200 && !url; i++) {
    const res = (await (await call(`/api/workflows/executions/${executionId}?includeData=1`)).json()) as any;
    if (res.execution?.status === "waiting") url = res.runData?.Url?.[0]?.data?.main?.[0]?.[0]?.json?.resumeUrl;
    if (!url) await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.match(url ?? "", new RegExp(`^/webhook-waiting/${executionId}/[\\w-]+$`));
  const resumed = await publicRaw(url ?? "", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(resumed.status, 200, await resumed.clone().text());
  assert.equal((await publicRaw(url ?? "", { method: "POST", body: "{}" })).status, 404);
});

test("segments are decoded; a broken escape is no path", () => {
  assert.deepEqual(segmentsAfter("/webhook/a/b%20c/", "/webhook"), ["a", "b c"]);
  assert.deepEqual(segmentsAfter("/webhook", "/webhook"), []);
  assert.equal(segmentsAfter("/webhook/%E0%A4%A", "/webhook"), undefined);
});
