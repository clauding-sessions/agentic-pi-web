// The Telegram plugin against a fake Bot API (the harness answers ctx.helpers.httpRequest).
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { runNode, runTrigger } = await jiti.import("../../../packages/workflow-sdk/src/index.ts");
const telegram = (await import("../nodes/telegram.node.js")).default;
const telegramTrigger = (await import("../nodes/telegram-trigger.node.js")).default;
const credentialModule = (await import("../credentials/telegram-api.credential.js")).default;
const credentials = { "telegram.api": { token: "123:ABC", server: "https://api.telegram.org" } };
const ok = (result) => ({ statusCode: 200, headers: {}, body: { ok: true, result } });

test("the credential puts the token into the URL; nodes never see it", () => {
  const request = credentialModule.authenticate(credentials["telegram.api"], { url: "https://telegram.invalid/sendMessage" });
  assert.equal(request.url, "https://api.telegram.org/bot123:ABC/sendMessage");
  assert.equal(credentialModule.authenticate(credentials["telegram.api"], { url: "https://telegram.invalid/file/photos/a.jpg" }).url, "https://api.telegram.org/file/bot123:ABC/photos/a.jpg");
});

test("send a message with buttons, a photo from a binary field; Telegram errors carry their description", async () => {
  const calls = [];
  const httpRequest = async (options) => {
    assert.equal(options.credential, "telegram.api");
    calls.push(options);
    const method = options.url.split("/").pop();
    if (method === "sendMessage" && options.body.chat_id === "bad") return { statusCode: 400, headers: {}, body: { ok: false, description: "Bad Request: chat not found" } };
    return ok({ message_id: 9, method });
  };
  let out = await runNode(telegram, { credentials, httpRequest, items: [{ json: { message: { chat: { id: 42 } } } }], parameters: { text: "=Hi {{ $json.message.chat.id }}", options: { parseMode: "HTML", buttons: '[[{"text":"Yes","callback_data":"y"}]]' } } });
  assert.equal(out.output[0][0].json.message_id, 9);
  assert.deepEqual(calls[0].body, { chat_id: 42, text: "Hi 42", parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "Yes", callback_data: "y" }]] } });
  out = await runNode(telegram, { credentials, httpRequest, parameters: { operation: "sendPhoto", chatId: "42", caption: "Chart" }, items: [{ json: {}, binary: { data: { id: "b", fileName: "c.png", mimeType: "image/png", fileSize: 3, data: Buffer.from("png").toString("base64") } } }] });
  const photo = calls[1];
  assert.equal(photo.formData.chat_id, "42");
  assert.equal(photo.formData.caption, "Chart");
  assert.equal(photo.formData.photo.fileName, "c.png");
  assert.equal(photo.formData.photo.data.toString(), "png");
  await assert.rejects(runNode(telegram, { credentials, httpRequest, parameters: { chatId: "bad", text: "x" } }), /chat not found/);
});

test("Telegram Trigger: skips what came while inactive, long-polls, filters chats, stops on deactivate", async () => {
  const pending = [{ update_id: 10, message: { chat: { id: 1 }, text: "old" } }];
  const queue = [];
  const requests = [];
  const httpRequest = async (options) => {
    const method = options.url.split("/").pop();
    requests.push({ method, body: options.body });
    if (method === "getMe") return ok({ username: "pi_bot" });
    if (method === "getUpdates" && options.body.offset === -1) return ok(pending.slice(-1));
    if (method === "getUpdates") {
      await new Promise((resolve) => setTimeout(resolve, 15));
      return ok(queue.splice(0).filter((update) => update.update_id >= options.body.offset));
    }
    throw new Error(`unexpected ${method}`);
  };
  const run = await runTrigger(telegramTrigger, { credentials, httpRequest, parameters: { chatIds: "42", updates: ["message", "callback_query"] } });
  queue.push(
    { update_id: 11, message: { chat: { id: 7 }, text: "stranger" } },
    { update_id: 12, message: { chat: { id: 42 }, from: { id: 42, first_name: "Ada" }, text: "hello" } },
    { update_id: 13, callback_query: { id: "cb", data: "yes", from: { id: 42, first_name: "Ada" }, message: { chat: { id: 42 } } } },
  );
  for (let attempt = 0; attempt < 100 && run.emitted.length < 2; attempt++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(run.emitted.map((entry) => entry.items[0].json.text), ["hello", "yes"]);
  assert.equal(run.emitted[0].items[0].json.chatInput, "hello");
  assert.equal(run.emitted[0].items[0].json.sessionId, "telegram-42");
  assert.equal(run.emitted[0].items[0].json.from.name, "Ada");
  const firstPoll = requests.find((entry) => entry.method === "getUpdates" && entry.body.offset !== -1);
  assert.equal(firstPoll.body.offset, 11, "the old update 10 was skipped");
  assert.deepEqual(firstPoll.body.allowed_updates, ["message", "callback_query"]);
  await run.deactivate();
  const count = requests.length;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(requests.length <= count + 1, "no polling after deactivate");
});
