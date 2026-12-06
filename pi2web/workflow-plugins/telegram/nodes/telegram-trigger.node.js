// Telegram Trigger (P7, D11): long polling with getUpdates, so it needs no public URL. Each update
// starts one execution; `chatIds` limits who may start the workflow (anyone can write to a bot).
// Messages that arrived while the workflow was inactive are skipped unless asked otherwise.
import { callBot, CREDENTIAL, methodUrl } from "../lib/api.js";

const POLL_TIMEOUT_S = 25;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** The update with the fields a workflow needs most at the top. */
export function updateItem(update) {
  const message = update.message ?? update.edited_message ?? update.channel_post ?? update.edited_channel_post ?? update.callback_query?.message;
  const from = update.message?.from ?? update.edited_message?.from ?? update.callback_query?.from;
  return {
    ...update,
    chatId: message?.chat?.id ?? null,
    text: update.callback_query ? update.callback_query.data ?? "" : message?.text ?? message?.caption ?? "",
    from: from ? { id: from.id, username: from.username ?? "", name: [from.first_name, from.last_name].filter(Boolean).join(" ") } : null,
    // Hosted chats (Chat Trigger) and agents read chatInput; a Telegram chat feels the same.
    chatInput: update.callback_query ? update.callback_query.data ?? "" : message?.text ?? message?.caption ?? "",
    sessionId: message?.chat?.id !== undefined ? `telegram-${message.chat.id}` : undefined,
  };
}

function chatAllowed(update, allowed) {
  if (!allowed.length) return true;
  const item = updateItem(update);
  return item.chatId !== null && allowed.includes(String(item.chatId));
}

/** @type {import("../../../packages/workflow-sdk/src/types").NodeType} */
const telegramTrigger = {
  apiVersion: 1,
  name: "trigger",
  displayName: "Telegram Trigger",
  description: "Starts the workflow for messages and button presses a Telegram bot receives",
  icon: "builtin:send",
  group: ["trigger"],
  aliases: ["telegram", "bot", "chat message", "on message"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [{ type: "main" }],
  credentials: [{ name: CREDENTIAL, required: true }],
  // Anyone who can message the bot controls its output: agents behind it work read-only unless their node says otherwise.
  publicInput: true,
  properties: [
    { name: "updates", displayName: "Updates", type: "multiOptions", default: ["message"], options: [
      { name: "Message", value: "message" },
      { name: "Edited message", value: "edited_message" },
      { name: "Button press", value: "callback_query" },
      { name: "Channel post", value: "channel_post" },
    ] },
    { name: "chatIds", displayName: "Only these chat IDs", type: "string", default: "", placeholder: "Empty: every chat; e.g. 123456789, -100987654321", hint: "Anyone who finds the bot can write to it" },
    { name: "downloadFiles", displayName: "Photos and documents as files", type: "boolean", default: false },
    { name: "skipPending", displayName: "Skip messages sent while inactive", type: "boolean", default: true },
  ],
  trigger: {
    async manualTrigger() {
      return [{ json: updateItem({ update_id: 1, message: { message_id: 1, date: Math.floor(Date.now() / 1000), chat: { id: 123456789, type: "private" }, from: { id: 123456789, first_name: "Ada", username: "ada" }, text: "Hello bot" } }) }];
    },
    async activate(ctx) {
      const http = (options) => ctx.helpers.httpRequest(options);
      const updates = [].concat(ctx.getNodeParameter("updates", ["message"]) ?? []);
      const allowed = String(ctx.getNodeParameter("chatIds", "") ?? "").split(/[\s,]+/).map((entry) => entry.trim()).filter(Boolean);
      const downloadFiles = ctx.getNodeParameter("downloadFiles", false) === true;
      // Checks the token now: a wrong one fails the activation instead of a silent loop.
      await callBot(http, "getMe");
      let offset = ctx.getState().cursor?.offset;
      if (offset === undefined && ctx.getNodeParameter("skipPending", true) !== false) {
        const last = await callBot(http, "getUpdates", { body: { offset: -1, timeout: 0 } });
        offset = last.length ? last[last.length - 1].update_id + 1 : 0;
        ctx.setState({ cursor: { offset } });
      }

      const download = async (update) => {
        const message = update.message ?? update.channel_post;
        const file = message?.document ?? (Array.isArray(message?.photo) ? message.photo[message.photo.length - 1] : undefined);
        if (!file?.file_id || (file.file_size ?? 0) > MAX_FILE_BYTES) return undefined;
        const info = await callBot(http, "getFile", { body: { file_id: file.file_id } });
        const bytes = await http({ url: methodUrl(`file/${info.file_path}`), credential: CREDENTIAL, responseType: "buffer" });
        const data = Buffer.from(bytes);
        if (data.length > MAX_FILE_BYTES) return undefined;
        return { data: { id: `telegram-${file.file_id}`, fileName: file.file_name ?? info.file_path.split("/").pop() ?? "file", mimeType: file.mime_type ?? (message.photo ? "image/jpeg" : "application/octet-stream"), fileSize: data.length, data: data.toString("base64") } };
      };

      const sleep = (ms) => new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        ctx.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
      });

      const loop = async () => {
        while (!ctx.signal.aborted) {
          try {
            const batch = await callBot(http, "getUpdates", { body: { ...(offset !== undefined ? { offset } : {}), timeout: POLL_TIMEOUT_S, allowed_updates: updates } }, { timeoutMs: (POLL_TIMEOUT_S + 10) * 1000 });
            for (const update of batch) {
              offset = update.update_id + 1;
              if (chatAllowed(update, allowed) && updates.some((kind) => update[kind] !== undefined)) {
                const binary = downloadFiles ? await download(update).catch(() => undefined) : undefined;
                await ctx.emit([{ json: updateItem(update), ...(binary ? { binary } : {}) }], { dedupeKey: `telegram:${update.update_id}` });
              }
              ctx.setState({ cursor: { offset } });
            }
          } catch (error) {
            if (ctx.signal.aborted) return;
            ctx.logger.warn(`Telegram polling failed: ${error instanceof Error ? error.message : String(error)}`);
            // 409: another getUpdates consumer or a webhook is set for this bot.
            await sleep(error && error.code === "telegram_conflict" ? 60_000 : 5_000);
          }
        }
      };
      void loop();
      return { deactivate() {} };
    },
  },
};

export default telegramTrigger;
