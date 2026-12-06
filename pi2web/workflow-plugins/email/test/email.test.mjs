// The e-mail plugin against fake SMTP and IMAP servers, through the SDK's harness.
import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { runNode, runTrigger } = await jiti.import("../../../packages/workflow-sdk/src/index.ts");
const send = (await import("../nodes/send.node.js")).default;
const imapTrigger = (await import("../nodes/imap-trigger.node.js")).default;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function listen(t, server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return server.address().port;
}

test("Send Email: SMTP dialogue with auth, recipients, text and an attachment", async (t) => {
  const received = { auth: null, from: null, to: [], data: "" };
  const server = net.createServer((socket) => {
    let inData = false;
    let buffer = "";
    socket.write("220 fake ESMTP\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (inData) {
        const end = buffer.indexOf("\r\n.\r\n");
        if (end < 0) return;
        received.data = buffer.slice(0, end);
        buffer = buffer.slice(end + 5);
        inData = false;
        socket.write("250 queued as 42\r\n");
      }
      let index;
      while (!inData && (index = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (/^EHLO/i.test(line)) socket.write("250-fake\r\n250 AUTH PLAIN LOGIN\r\n");
        else if (/^AUTH PLAIN/i.test(line)) {
          received.auth = Buffer.from(line.split(" ")[2], "base64").toString("utf8").split("\0").slice(1);
          socket.write("235 ok\r\n");
        } else if (/^MAIL FROM/i.test(line)) {
          received.from = line;
          socket.write("250 ok\r\n");
        } else if (/^RCPT TO/i.test(line)) {
          received.to.push(line);
          socket.write("250 ok\r\n");
        } else if (/^DATA/i.test(line)) {
          inData = true;
          socket.write("354 go\r\n");
        } else if (/^QUIT/i.test(line)) socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
  const port = await listen(t, server);
  const { output } = await runNode(send, {
    credentials: { "email.smtp": { host: "127.0.0.1", port, secure: false, user: "pi", password: "pw", from: "Pi <pi@example.com>" } },
    parameters: { to: "ada@example.com; linus@example.com", subject: "={{ $json.subject }}", text: "Hello there", options: { attachments: "report" } },
    items: [{ json: { subject: "Weekly" }, binary: { report: { id: "r", fileName: "r.csv", mimeType: "text/csv", fileSize: 3, data: Buffer.from("a,b").toString("base64") } } }],
  });
  assert.deepEqual(output[0][0].json.accepted, ["ada@example.com", "linus@example.com"]);
  assert.deepEqual(received.auth, ["pi", "pw"]);
  assert.match(received.from, /pi@example\.com/);
  assert.equal(received.to.length, 2);
  assert.match(received.data, /Subject: Weekly/);
  assert.match(received.data, /Hello there/);
  assert.match(received.data, /filename=r\.csv/);
});

function rawMail(subject, body) {
  return Buffer.from(`From: Ada <ada@example.com>\r\nTo: pi@example.com\r\nSubject: ${subject}\r\nMessage-ID: <${subject}@example.com>\r\nDate: Mon, 30 Nov 2026 10:00:00 +0000\r\nContent-Type: multipart/mixed; boundary=b1\r\n\r\n--b1\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n--b1\r\nContent-Type: text/plain; name=note.txt\r\nContent-Disposition: attachment; filename=note.txt\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from("attached!").toString("base64")}\r\n--b1--\r\n`);
}

test("Email Trigger: its mail is public data (agents behind it work read-only)", () => {
  assert.equal(imapTrigger.publicInput, true);
});

test("Email Trigger: starts from now, emits new unread mail with attachments, marks it read", async (t) => {
  const mailbox = [{ uid: 1, seen: true, raw: rawMail("old", "old mail") }, { uid: 2, seen: false, raw: rawMail("older", "still old") }];
  const commands = [];
  const server = net.createServer((socket) => {
    socket.write("* OK fake IMAP ready\r\n");
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let index;
      while ((index = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const [tag, ...rest] = line.split(" ");
        const command = rest.join(" ");
        commands.push(command);
        if (/^CAPABILITY/i.test(command)) socket.write(`* CAPABILITY IMAP4rev1\r\n${tag} OK\r\n`);
        else if (/^LOGIN "pi" "secret"/.test(command)) socket.write(`${tag} OK logged in\r\n`);
        else if (/^LOGIN/.test(command)) socket.write(`${tag} NO wrong password\r\n`);
        else if (/^SELECT/i.test(command)) socket.write(`* ${mailbox.length} EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n* OK [UIDNEXT ${Math.max(...mailbox.map((mail) => mail.uid)) + 1}] ok\r\n${tag} OK [READ-WRITE] done\r\n`);
        else if (/^UID SEARCH/i.test(command)) {
          const from = Number(/UID (\d+):\*/.exec(command)[1]);
          const unseen = /UNSEEN/.test(command);
          const hits = mailbox.filter((mail) => mail.uid >= from && (!unseen || !mail.seen)).map((mail) => mail.uid);
          socket.write(`* SEARCH ${hits.join(" ")}\r\n${tag} OK\r\n`);
        } else if (/^UID FETCH/i.test(command)) {
          const uids = /UID FETCH ([\d,]+)/.exec(command)[1].split(",").map(Number);
          for (const [position, mail] of mailbox.entries()) {
            if (!uids.includes(mail.uid)) continue;
            socket.write(`* ${position + 1} FETCH (UID ${mail.uid} FLAGS (${mail.seen ? "\\Seen" : ""}) BODY[] {${mail.raw.length}}\r\n`);
            socket.write(mail.raw);
            socket.write(")\r\n");
          }
          socket.write(`${tag} OK\r\n`);
        } else if (/^UID STORE/i.test(command)) {
          for (const uid of /UID STORE ([\d,]+)/.exec(command)[1].split(",").map(Number)) mailbox.find((mail) => mail.uid === uid).seen = true;
          socket.write(`${tag} OK\r\n`);
        } else if (/^LOGOUT/i.test(command)) socket.end(`* BYE\r\n${tag} OK\r\n`);
        else socket.write(`${tag} BAD unknown\r\n`);
      }
    });
  });
  const port = await listen(t, server);
  const credentials = { "email.imap": { host: "127.0.0.1", port, secure: false, allowPlain: true, user: "pi", password: "secret" } };
  const run = await runTrigger(imapTrigger, { credentials, parameters: { markAsRead: true, downloadAttachments: true } });
  t.after(() => run.deactivate());
  assert.equal(run.emitted.length, 0, "existing mail does not fire");
  mailbox.push({ uid: 3, seen: false, raw: rawMail("fresh", "brand new") });
  run.fireScheduled();
  for (let attempt = 0; attempt < 50 && run.emitted.length === 0; attempt++) await wait(20);
  assert.equal(run.emitted.length, 1);
  const item = run.emitted[0].items[0];
  assert.equal(item.json.subject, "fresh");
  assert.equal(item.json.from, "Ada <ada@example.com>");
  assert.match(item.json.text, /brand new/);
  assert.equal(item.json.attachments[0].fileName, "note.txt");
  assert.equal(Buffer.from(item.binary.attachment_0.data, "base64").toString(), "attached!");
  assert.equal(run.emitted[0].dedupeKey, "7:3");
  for (let attempt = 0; attempt < 50 && !mailbox[2].seen; attempt++) await wait(20);
  assert.equal(mailbox[2].seen, true, "marked as read");
  assert.ok(commands.some((command) => /BODY\.PEEK\[\]/.test(command)), "fetching does not mark as read by itself");

  // A wrong password fails the activation.
  await assert.rejects(runTrigger(imapTrigger, { credentials: { "email.imap": { ...credentials["email.imap"], password: "nope" } } }), /LOGIN failed: wrong password/);
});
