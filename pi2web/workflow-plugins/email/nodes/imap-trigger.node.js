// Email Trigger (IMAP) (P7, D11): polls a mailbox and starts one execution per new mail. Only
// mails that arrive after the activation count (the cursor is UIDVALIDITY + the last UID);
// attachments come as binary fields (inline: no execution exists while the mail is read).
import PostalMime from "postal-mime";
import { withImap } from "../lib/imap.js";

const MAX_PER_POLL = 50;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

function address(entry) {
  if (!entry) return undefined;
  return entry.name ? `${entry.name} <${entry.address ?? ""}>` : entry.address ?? "";
}

/** A parsed mail as the item the workflow gets. */
export async function mailItem(raw, uid, options = {}) {
  const parsed = await PostalMime.parse(raw);
  const json = {
    uid,
    messageId: parsed.messageId ?? "",
    from: address(parsed.from) ?? "",
    to: (parsed.to ?? []).map(address).join(", "),
    cc: (parsed.cc ?? []).map(address).join(", "),
    subject: parsed.subject ?? "",
    date: parsed.date ?? "",
    text: parsed.text ?? "",
    ...(options.includeHtml !== false ? { html: parsed.html ?? "" } : {}),
    attachments: (parsed.attachments ?? []).map((attachment) => ({ fileName: attachment.filename ?? "", mimeType: attachment.mimeType, size: attachment.content.byteLength ?? attachment.content.length })),
  };
  const binary = {};
  if (options.downloadAttachments) {
    (parsed.attachments ?? []).forEach((attachment, index) => {
      const content = Buffer.from(attachment.content);
      if (content.length > MAX_ATTACHMENT_BYTES) return;
      binary[`attachment_${index}`] = { id: `mail-${uid}-${index}`, fileName: attachment.filename ?? `attachment-${index}`, mimeType: attachment.mimeType || "application/octet-stream", fileSize: content.length, data: content.toString("base64") };
    });
  }
  return { json, ...(Object.keys(binary).length ? { binary } : {}) };
}

/** @type {import("../../../packages/workflow-sdk/src/types").NodeType} */
const imapTrigger = {
  apiVersion: 1,
  name: "imapTrigger",
  displayName: "Email Trigger (IMAP)",
  description: "Starts the workflow for every new e-mail in a mailbox",
  icon: "builtin:send",
  group: ["trigger"],
  aliases: ["email", "mail", "imap", "inbox", "new mail"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [{ type: "main" }],
  credentials: [{ name: "email.imap", required: true }],
  // Anyone can send a mail: agents behind it work read-only unless their node says otherwise.
  publicInput: true,
  properties: [
    { name: "mailbox", displayName: "Mailbox", type: "string", default: "INBOX" },
    { name: "intervalMinutes", displayName: "Check every (minutes)", type: "number", default: 1, typeOptions: { minValue: 1 } },
    { name: "onlyUnread", displayName: "Only unread mail", type: "boolean", default: true },
    { name: "markAsRead", displayName: "Mark as read", type: "boolean", default: false },
    { name: "downloadAttachments", displayName: "Attachments as files", type: "boolean", default: false },
  ],
  trigger: {
    async manualTrigger() {
      return [{ json: { uid: 1, messageId: "<example@example.com>", from: "Ada <ada@example.com>", to: "you@example.com", cc: "", subject: "Example", date: new Date().toISOString(), text: "Hello", html: "", attachments: [] } }];
    },
    async activate(ctx) {
      const mailbox = String(ctx.getNodeParameter("mailbox", "INBOX") || "INBOX");
      const intervalMs = Math.max(1, Number(ctx.getNodeParameter("intervalMinutes", 1)) || 1) * 60_000;
      const onlyUnread = ctx.getNodeParameter("onlyUnread", true) !== false;
      const markAsRead = ctx.getNodeParameter("markAsRead", false) === true;
      const downloadAttachments = ctx.getNodeParameter("downloadAttachments", false) === true;
      const data = await ctx.getCredentials("email.imap");
      let stopped = false;

      const poll = async () => {
        const cursor = ctx.getState().cursor ?? {};
        await withImap(data, async (client) => {
          const box = await client.select(mailbox);
          // A new mailbox (or one rebuilt by the server): start from now, not from its history.
          if (cursor.uidValidity !== box.uidValidity || typeof cursor.lastUid !== "number") {
            ctx.setState({ cursor: { uidValidity: box.uidValidity, lastUid: Math.max(0, (box.uidNext || 1) - 1) } });
            return;
          }
          const uids = (await client.search(`UID ${cursor.lastUid + 1}:*${onlyUnread ? " UNSEEN" : ""}`)).filter((uid) => uid > cursor.lastUid).slice(0, MAX_PER_POLL);
          if (!uids.length) return;
          const messages = await client.fetch(uids);
          let lastUid = cursor.lastUid;
          for (const message of messages) {
            const item = await mailItem(message.raw, message.uid, { downloadAttachments });
            await ctx.emit([item], { dedupeKey: `${box.uidValidity}:${message.uid}` });
            lastUid = Math.max(lastUid, message.uid);
            ctx.setState({ cursor: { uidValidity: box.uidValidity, lastUid } });
          }
          if (markAsRead) await client.addFlags(messages.map((message) => message.uid), ["\\Seen"]);
        });
      };

      const loop = () => {
        if (stopped || ctx.signal.aborted) return;
        void poll()
          .catch((error) => ctx.logger.warn(`IMAP poll failed: ${error instanceof Error ? error.message : String(error)}`))
          .finally(() => {
            if (stopped || ctx.signal.aborted) return;
            ctx.schedule(new Date(Date.now() + intervalMs), loop);
          });
      };
      // The first poll sets the cursor (and checks the login).
      await poll();
      ctx.schedule(new Date(Date.now() + intervalMs), loop);
      return {
        deactivate() {
          stopped = true;
        },
      };
    },
  },
};

export default imapTrigger;
