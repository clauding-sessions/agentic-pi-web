// Telegram (P7, D11): what a bot does in a chat: send text, photos and documents (from binary
// fields), edit and delete messages, show "typing", answer button presses, read a chat.
import { callBot, CREDENTIAL } from "../lib/api.js";

const show = (operations) => ({ show: { operation: operations } });

function parseKeyboard(value, itemIndex) {
  if (value === undefined || value === null || value === "" || value === "[]") return undefined;
  let rows = value;
  if (typeof value === "string") {
    try {
      rows = JSON.parse(value);
    } catch {
      throw Object.assign(new Error("The buttons are not valid JSON"), { code: "invalid_parameter", itemIndex });
    }
  }
  if (!Array.isArray(rows)) throw Object.assign(new Error("Buttons are rows of { text, callback_data | url }"), { code: "invalid_parameter", itemIndex });
  return { inline_keyboard: rows.map((row) => (Array.isArray(row) ? row : [row])) };
}

/** @type {import("../../../packages/workflow-sdk/src/types").NodeType} */
const telegram = {
  apiVersion: 1,
  name: "telegram",
  displayName: "Telegram",
  description: "Sends messages, photos and documents with a Telegram bot, edits and deletes them",
  icon: "builtin:send",
  group: ["action"],
  aliases: ["telegram", "bot", "chat message", "notify"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  sideEffects: true,
  credentials: [{ name: CREDENTIAL, required: true }],
  properties: [
    { name: "operation", displayName: "Operation", type: "options", default: "sendMessage", noDataExpression: true, options: [
      { name: "Send message", value: "sendMessage" },
      { name: "Send photo", value: "sendPhoto" },
      { name: "Send document", value: "sendDocument" },
      { name: "Edit message text", value: "editMessageText" },
      { name: "Delete message", value: "deleteMessage" },
      { name: "Show typing", value: "sendChatAction" },
      { name: "Answer button press", value: "answerCallbackQuery" },
      { name: "Get chat", value: "getChat" },
    ] },
    { name: "chatId", displayName: "Chat ID", type: "string", default: "={{ $json.message?.chat?.id ?? $json.chatId }}", required: true, displayOptions: { hide: { operation: ["answerCallbackQuery"] } } },
    { name: "messageId", displayName: "Message ID", type: "number", default: 0, displayOptions: show(["editMessageText", "deleteMessage"]) },
    { name: "text", displayName: "Text", type: "string", default: "", typeOptions: { rows: 5 }, displayOptions: show(["sendMessage", "editMessageText", "answerCallbackQuery"]) },
    { name: "binaryProperty", displayName: "File (binary field)", type: "string", default: "data", displayOptions: show(["sendPhoto", "sendDocument"]) },
    { name: "caption", displayName: "Caption", type: "string", default: "", displayOptions: show(["sendPhoto", "sendDocument"]) },
    { name: "callbackQueryId", displayName: "Button press ID", type: "string", default: "={{ $json.callback_query?.id }}", displayOptions: show(["answerCallbackQuery"]) },
    { name: "options", displayName: "Options", type: "collection", default: {}, displayOptions: show(["sendMessage", "sendPhoto", "sendDocument", "editMessageText"]), options: [
      { name: "parseMode", displayName: "Formatting", type: "options", default: "", options: [
        { name: "None", value: "" }, { name: "Markdown (V2)", value: "MarkdownV2" }, { name: "HTML", value: "HTML" },
      ] },
      { name: "buttons", displayName: "Buttons (JSON rows)", type: "json", default: "[]", placeholder: "[[{\"text\":\"Yes\",\"callback_data\":\"yes\"}]]" },
      { name: "replyToMessageId", displayName: "Reply to message ID", type: "number", default: 0 },
      { name: "disableNotification", displayName: "Silent", type: "boolean", default: false },
      { name: "disablePreview", displayName: "No link preview", type: "boolean", default: false },
    ] },
  ],
  async execute(ctx) {
    const http = (options) => ctx.helpers.httpRequest(options);
    const input = ctx.getInputData();
    const items = input.length ? input : [{ json: {} }];
    const output = [];
    for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
      const param = (name, fallback) => ctx.getNodeParameter(name, itemIndex, fallback);
      const operation = param("operation", "sendMessage");
      const chatId = param("chatId", "");
      const options = param("options", {}) ?? {};
      const common = {
        ...(options.parseMode ? { parse_mode: options.parseMode } : {}),
        ...(parseKeyboard(options.buttons, itemIndex) ? { reply_markup: parseKeyboard(options.buttons, itemIndex) } : {}),
        ...(Number(options.replyToMessageId) ? { reply_parameters: { message_id: Number(options.replyToMessageId) } } : {}),
        ...(options.disableNotification ? { disable_notification: true } : {}),
      };
      if (operation !== "answerCallbackQuery" && (chatId === "" || chatId === undefined || chatId === null)) {
        throw Object.assign(new Error("The chat ID is required"), { code: "invalid_parameter", itemIndex });
      }
      let result;
      try {
        switch (operation) {
          case "sendMessage":
            result = await callBot(http, "sendMessage", { body: { chat_id: chatId, text: String(param("text", "")), ...common, ...(options.disablePreview ? { link_preview_options: { is_disabled: true } } : {}) } });
            break;
          case "sendPhoto":
          case "sendDocument": {
            const field = String(param("binaryProperty", "data") || "data");
            const ref = items[itemIndex].binary?.[field];
            if (!ref) throw Object.assign(new Error(`The item has no binary field "${field}"`), { code: "invalid_parameter" });
            const parts = { chat_id: String(chatId), [operation === "sendPhoto" ? "photo" : "document"]: { data: await ctx.helpers.getBinaryDataBuffer(itemIndex, field), fileName: ref.fileName ?? field, mimeType: ref.mimeType } };
            if (param("caption", "")) parts.caption = String(param("caption", ""));
            for (const [key, value] of Object.entries(common)) parts[key] = typeof value === "string" ? value : JSON.stringify(value);
            result = await callBot(http, operation, { formData: parts });
            break;
          }
          case "editMessageText":
            result = await callBot(http, "editMessageText", { body: { chat_id: chatId, message_id: Number(param("messageId", 0)), text: String(param("text", "")), ...common } });
            break;
          case "deleteMessage":
            result = { deleted: await callBot(http, "deleteMessage", { body: { chat_id: chatId, message_id: Number(param("messageId", 0)) } }) };
            break;
          case "sendChatAction":
            result = { sent: await callBot(http, "sendChatAction", { body: { chat_id: chatId, action: "typing" } }) };
            break;
          case "answerCallbackQuery":
            result = { answered: await callBot(http, "answerCallbackQuery", { body: { callback_query_id: String(param("callbackQueryId", "")), ...(param("text", "") ? { text: String(param("text", "")) } : {}) } }) };
            break;
          case "getChat":
            result = await callBot(http, "getChat", { body: { chat_id: chatId } });
            break;
          default:
            throw Object.assign(new Error(`Unknown operation "${operation}"`), { code: "invalid_parameter" });
        }
      } catch (error) {
        if (error && typeof error === "object") error.itemIndex ??= itemIndex;
        throw error;
      }
      output.push({ json: result ?? {}, pairedItem: { item: itemIndex } });
    }
    return [output];
  },
};

export default telegram;
