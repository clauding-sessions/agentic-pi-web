import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// P6: hosted forms (Form Trigger, Form pages over form waits, completion, Basic Auth) and hosted
// chats (page, message stream, answer field), through the same route functions Next calls.
const jiti = createJiti(import.meta.url, { interopDefault: true });
const root = mkdtempSync(join(tmpdir(), "pi-web-hosted-"));
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
test.after(() => rmSync(root, { recursive: true, force: true }));
const { createWorkflowService } = await jiti.import("../service.ts");
const { handleHostedForm, handleFormWaiting, handleHostedChat, chatAnswer } = await jiti.import("./routes.ts");
const { handleWebhook } = await jiti.import("../triggers/webhook-router.ts");
const { readFormSubmission, normalizeFields, renderFormPage } = await jiti.import("./form-html.ts");

const service = createWorkflowService({ agentDir: join(root, "agent"), assertCwdAllowed: async () => {} });
await service.started;
test.after(() => service.close());

async function activate(workflow) {
  const created = service.store.create(workflow);
  service.store.setActive(created.id, true);
  const state = await service.triggers.onSaved(service.store.get(created.id));
  assert.ok(!state.error, JSON.stringify(state));
  return service.store.get(created.id);
}

const post = (url, fields, headers = {}) => new Request(`http://localhost${url}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(fields).toString() });

test("a form submission reads types, required fields and choices", async () => {
  const fields = normalizeFields({ values: [
    { fieldLabel: "Name", fieldType: "text", requiredField: true },
    { fieldLabel: "Age", fieldType: "number" },
    { fieldLabel: "Color", fieldType: "dropdown", fieldOptions: "red\ngreen" },
    { fieldLabel: "Tags", fieldType: "checkbox", fieldOptions: "a, b, c" },
  ] });
  const body = (values) => Buffer.from(new URLSearchParams(values).toString());
  const ok = await readFormSubmission(fields, "application/x-www-form-urlencoded", body([["Name", "Ada"], ["Age", "36"], ["Color", "green"], ["Tags", "a"], ["Tags", "c"]]));
  assert.deepEqual(ok.item.json, { Name: "Ada", Age: 36, Color: "green", Tags: ["a", "c"] });
  assert.match((await readFormSubmission(fields, "application/x-www-form-urlencoded", body([["Age", "1"]]))).error, /Name/);
  assert.match((await readFormSubmission(fields, "application/x-www-form-urlencoded", body([["Name", "x"], ["Age", "zz"]]))).error, /number/);
  assert.match((await readFormSubmission(fields, "application/x-www-form-urlencoded", body([["Name", "x"], ["Color", "blue"]]))).error, /offered/);
  assert.doesNotMatch(renderFormPage({ title: "<b>x</b>", buttonLabel: "Go", fields }), /<b>x<\/b>/, "values are escaped");
});

test("a multi-page form: trigger page, a Form page over a one-time URL, the completion", async () => {
  const workflow = await activate({
    name: "Feedback",
    nodes: [
      { id: "t", name: "Form", type: "pi.formTrigger", typeVersion: 1, position: [0, 0], parameters: { path: "feedback", formTitle: "Feedback", formFields: { values: [{ fieldLabel: "Name", fieldType: "text", requiredField: true }] } } },
      { id: "p", name: "Approve", type: "core.form", typeVersion: 1, position: [200, 0], parameters: { operation: "page", formTitle: "Approve?", formFields: { values: [{ fieldLabel: "Decision", fieldType: "dropdown", fieldOptions: "yes\nno", requiredField: true }] } } },
      { id: "c", name: "Done", type: "core.form", typeVersion: 1, position: [400, 0], parameters: { operation: "completion", completionTitle: "All set", completionMessage: "={{ $('Form').item.json.Name }} said {{ $json.Decision }}" } },
    ],
    connections: { Form: { main: [[{ node: "Approve", type: "main", index: 0 }]] }, Approve: { main: [[{ node: "Done", type: "main", index: 0 }]] } },
  });
  const page = await handleHostedForm(service, new Request("http://localhost/form/feedback"), "production", ["feedback"]);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /default-src 'none'/);
  assert.match(await page.text(), /name="Name"/);
  assert.equal((await handleHostedForm(service, post("/form/feedback", {}), "production", ["feedback"])).status, 422);

  const submitted = await handleHostedForm(service, post("/form/feedback", { Name: "Ada" }), "production", ["feedback"]);
  assert.equal(submitted.status, 303);
  const location = submitted.headers.get("location");
  const [, , executionId, token] = location.split("/");
  assert.equal(service.executions.get(executionId).status, "waiting");
  const second = await handleFormWaiting(service, new Request(`http://localhost${location}`), executionId, token);
  assert.match(await second.text(), /Approve\?/);
  assert.equal((await handleFormWaiting(service, new Request(`http://localhost${location}`), executionId, "wrong")).status, 404);
  // The generic resume webhook does not resume a form page.
  const { resumeWebhook } = await jiti.import("../engine/resume-route.ts");
  assert.equal((await resumeWebhook(new Request(`http://localhost/webhook-waiting/${executionId}/${token}`, { method: "POST" }), { params: Promise.resolve({ executionId, token }) })).status, 404);

  const done = await handleFormWaiting(service, post(location, { Decision: "yes" }), executionId, token);
  assert.equal(done.status, 200);
  const text = await done.text();
  assert.match(text, /All set/);
  assert.match(text, /Ada said yes/);
  assert.equal(service.executions.get(executionId).status, "success");
  assert.equal((await handleFormWaiting(service, post(location, { Decision: "no" }), executionId, token)).status, 404, "the URL works once");
  // Only the form pages answer for a form trigger, not /webhook.
  assert.equal((await handleWebhook(service, post("/webhook/form/feedback", { Name: "x" }), "production", ["form", "feedback"])).status, 404);
  const { publicRouteUrl } = await jiti.import("../triggers/manager.ts");
  assert.ok(workflow.active);
  assert.equal(publicRouteUrl("https://pi.example", "form/feedback", "pi.formTrigger"), "https://pi.example/form/feedback");
  assert.equal(publicRouteUrl("https://pi.example", "chat/abc", "pi.chatTrigger", "test"), "https://pi.example/chat-test/abc");
  assert.equal(publicRouteUrl("https://pi.example", "orders", "pi.webhook"), "https://pi.example/webhook/orders");
});

test("a form behind Basic Auth asks for the credential", async () => {
  const credential = service.credentials.create({ name: "Form login", type: "httpBasicAuth", data: { user: "ada", password: "lovelace" } });
  await activate({
    name: "Private form",
    nodes: [{ id: "t", name: "Form", type: "pi.formTrigger", typeVersion: 1, position: [0, 0], parameters: { path: "private", authentication: "basicAuth", formFields: { values: [{ fieldLabel: "Note", fieldType: "textarea" }] } }, credentials: { httpBasicAuth: { id: credential.id, name: credential.name } } }],
    connections: {},
  });
  const anonymous = await handleHostedForm(service, new Request("http://localhost/form/private"), "production", ["private"]);
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.headers.get("www-authenticate"), /Basic/);
  const wrong = await handleHostedForm(service, new Request("http://localhost/form/private", { headers: { authorization: `Basic ${Buffer.from("ada:nope").toString("base64")}` } }), "production", ["private"]);
  assert.equal(wrong.status, 401);
  const right = await handleHostedForm(service, post("/form/private", { Note: "hi" }, { authorization: `Basic ${Buffer.from("ada:lovelace").toString("base64")}` }), "production", ["private"]);
  assert.equal(right.status, 200);
  assert.match(await right.text(), /Thank you/);
});

test("a hosted chat streams the run and answers with the last node", async () => {
  const workflow = await activate({
    name: "Echo chat",
    nodes: [
      { id: "t", name: "Chat", type: "pi.chatTrigger", typeVersion: 1, position: [0, 0], parameters: { title: "Echo" } },
      { id: "s", name: "Answer", type: "core.set", typeVersion: 1, position: [200, 0], parameters: { mode: "manual", assignments: { assignments: [{ id: "a", name: "text", type: "string", value: "=echo: {{ $json.chatInput }} ({{ $json.sessionId }})" }] } } },
    ],
    connections: { Chat: { main: [[{ node: "Answer", type: "main", index: 0 }]] } },
  });
  const id = workflow.nodes[0].webhookId;
  const page = await handleHostedChat(service, new Request(`http://localhost/chat/${id}`), "production", [id]);
  assert.equal(page.status, 200);
  const nonce = /script-src 'nonce-([^']+)'/.exec(page.headers.get("content-security-policy"))[1];
  assert.match(await page.text(), new RegExp(`<script nonce="${nonce.replace(/[+/=]/g, "\\$&")}">`));
  const ask = (body) => handleHostedChat(service, new Request(`http://localhost/chat/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), "production", [id]);
  assert.equal((await ask({ sessionId: "x", chatInput: "hi" })).status, 400, "the session id is checked");
  const answer = await ask({ sessionId: "visitor-123456", chatInput: "hi" });
  assert.equal(answer.status, 200);
  const lines = (await answer.text()).trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(lines[0].type, "start");
  assert.deepEqual(lines.at(-1), { type: "done", text: "echo: hi (visitor-123456)" });
  assert.equal(chatAnswer([{ json: { output: "o" } }], ""), "o");
  assert.equal(chatAnswer([{ json: { reply: "r", text: "t" } }], "reply"), "r");
});

test("Send and Wait for Approval waits on a page with two buttons and takes the matching output", async () => {
  const workflow = service.store.create({
    name: "Approve it",
    nodes: [
      { id: "m", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "a", name: "Approve?", type: "core.approval", typeVersion: 1, position: [200, 0], parameters: { title: "Ship it?", message: "Release 1.2", sendPush: false } },
      { id: "y", name: "Yes", type: "core.noOp", typeVersion: 1, position: [400, -80], parameters: {} },
      { id: "n", name: "No", type: "core.noOp", typeVersion: 1, position: [400, 80], parameters: {} },
    ],
    connections: { Start: { main: [[{ node: "Approve?", type: "main", index: 0 }]] }, "Approve?": { main: [[{ node: "Yes", type: "main", index: 0 }], [{ node: "No", type: "main", index: 0 }]] } },
  });
  const started = service.run({ workflow, mode: "trigger", triggerNode: "Start" });
  const waiting = await started.result;
  assert.equal(waiting.status, "waiting");
  const url = `/form-waiting/${started.executionId}/${waiting.resumeToken}`;
  const page = await (await handleFormWaiting(service, new Request(`http://localhost${url}`), started.executionId, waiting.resumeToken)).text();
  assert.match(page, /Ship it\?/);
  assert.match(page, /name="__decision" value="approve"/);
  assert.match(page, /name="__decision" value="reject"/);
  assert.equal((await handleFormWaiting(service, post(url, { __decision: "maybe" }), started.executionId, waiting.resumeToken)).status, 422);
  const done = await handleFormWaiting(service, post(url, { __decision: "reject" }), started.executionId, waiting.resumeToken);
  assert.equal(done.status, 200);
  const data = service.executions.getData(started.executionId);
  assert.equal(data.runData.Yes, undefined);
  assert.equal(data.runData.No[0].data.main[0][0].json.decision, "reject");
  assert.equal(data.runData.No[0].data.main[0][0].json.approved, false);
});

test("Form Trigger: a redirect as completion, or the answer of a Respond to Webhook node", async () => {
  await activate({
    name: "Redirecting form",
    nodes: [
      { id: "t", name: "Form", type: "pi.formTrigger", typeVersion: 1, position: [0, 0], parameters: { path: "go-on", formFields: { values: [{ fieldLabel: "Name", fieldType: "text" }] }, completionType: "redirect", redirectUrl: "https://example.com/thanks" } },
    ],
    connections: {},
  });
  const redirected = await handleHostedForm(service, post("/form/go-on", { Name: "Ada" }), "production", ["go-on"]);
  assert.equal(redirected.status, 303);
  assert.equal(redirected.headers.get("location"), "https://example.com/thanks");

  await activate({
    name: "Answering form",
    nodes: [
      { id: "t", name: "Form", type: "pi.formTrigger", typeVersion: 1, position: [0, 0], parameters: { path: "answer", formFields: { values: [{ fieldLabel: "Name", fieldType: "text" }] }, responseMode: "responseNode" } },
      { id: "r", name: "Reply", type: "core.respondToWebhook", typeVersion: 1, position: [200, 0], parameters: { respondWith: "text", responseText: "=<p>Hello {{ $json.Name }}</p>", options: { responseCode: 201, responseHeaders: { entries: [{ name: "Content-Type", value: "text/html" }] } } } },
    ],
    connections: { Form: { main: [[{ node: "Reply", type: "main", index: 0 }]] } },
  });
  const answered = await handleHostedForm(service, post("/form/answer", { Name: "Linus" }), "production", ["answer"]);
  assert.equal(answered.status, 201);
  assert.equal(await answered.text(), "<p>Hello Linus</p>");
});
