// Send Email (P7, D11): over the SMTP credential; text, HTML or both, attachments from binary fields.
import { smtpTransport } from "../lib/smtp.js";

const list = (value) => String(value ?? "").split(/[,;\n]+/).map((entry) => entry.trim()).filter(Boolean);

/** @type {import("../../../packages/workflow-sdk/src/types").NodeType} */
const send = {
  apiVersion: 1,
  name: "send",
  displayName: "Send Email",
  description: "Sends an e-mail through an SMTP server",
  icon: "builtin:send",
  group: ["action"],
  aliases: ["email", "mail", "smtp", "send mail"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  sideEffects: true,
  credentials: [{ name: "email.smtp", required: true }],
  properties: [
    { name: "from", displayName: "From", type: "string", default: "", placeholder: "Empty: the credential's sender" },
    { name: "to", displayName: "To", type: "string", default: "", required: true, placeholder: "ada@example.com, linus@example.com" },
    { name: "subject", displayName: "Subject", type: "string", default: "" },
    { name: "format", displayName: "Format", type: "options", default: "text", options: [
      { name: "Text", value: "text" },
      { name: "HTML", value: "html" },
      { name: "Both", value: "both" },
    ] },
    { name: "text", displayName: "Text", type: "string", default: "", typeOptions: { rows: 6 }, displayOptions: { show: { format: ["text", "both"] } } },
    { name: "html", displayName: "HTML", type: "string", default: "", typeOptions: { rows: 6 }, displayOptions: { show: { format: ["html", "both"] } } },
    { name: "options", displayName: "Options", type: "collection", default: {}, options: [
      { name: "cc", displayName: "CC", type: "string", default: "" },
      { name: "bcc", displayName: "BCC", type: "string", default: "" },
      { name: "replyTo", displayName: "Reply to", type: "string", default: "" },
      { name: "attachments", displayName: "Attachments (binary fields)", type: "string", default: "", placeholder: "data, report" },
    ] },
  ],
  async execute(ctx) {
    const data = await ctx.getCredentials("email.smtp");
    const transport = smtpTransport(data);
    const input = ctx.getInputData();
    const items = input.length ? input : [{ json: {} }];
    const output = [];
    try {
      for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
        const param = (name, fallback) => ctx.getNodeParameter(name, itemIndex, fallback);
        const options = param("options", {}) ?? {};
        const format = param("format", "text");
        const to = list(param("to", ""));
        if (!to.length) throw Object.assign(new Error("At least one recipient is required"), { code: "invalid_parameter", itemIndex });
        const from = String(param("from", "") || data.from || data.user || "");
        if (!from) throw Object.assign(new Error("No sender: set From or the credential's default sender"), { code: "invalid_parameter", itemIndex });
        const attachments = [];
        for (const field of list(options.attachments)) {
          const ref = items[itemIndex].binary?.[field];
          if (!ref) continue;
          attachments.push({ filename: ref.fileName ?? field, contentType: ref.mimeType, content: await ctx.helpers.getBinaryDataBuffer(itemIndex, field) });
        }
        try {
          const info = await transport.sendMail({
            from,
            to,
            ...(list(options.cc).length ? { cc: list(options.cc) } : {}),
            ...(list(options.bcc).length ? { bcc: list(options.bcc) } : {}),
            ...(options.replyTo ? { replyTo: String(options.replyTo) } : {}),
            subject: String(param("subject", "")),
            ...(format !== "html" ? { text: String(param("text", "")) } : {}),
            ...(format !== "text" ? { html: String(param("html", "")) } : {}),
            ...(attachments.length ? { attachments } : {}),
          });
          output.push({ json: { messageId: info.messageId, accepted: info.accepted, rejected: info.rejected, response: info.response }, pairedItem: { item: itemIndex } });
        } catch (error) {
          throw Object.assign(new Error(`The mail could not be sent: ${error instanceof Error ? error.message : String(error)}`), { code: "email_failed", itemIndex });
        }
      }
    } finally {
      transport.close();
    }
    return [output];
  },
};

export default send;
