// A small IMAP4rev1 client for the Email Trigger: LOGIN, SELECT, UID SEARCH, UID FETCH, UID STORE,
// LOGOUT, over TLS or plain with STARTTLS. Responses are read with their literals ({n}\r\n…), so a
// message body arrives as raw bytes for the MIME parser.
import net from "node:net";
import tls from "node:tls";

const TIMEOUT_MS = 60_000;

/** "a b" → "\"a b\"" with \ and " escaped (IMAP quoted string). */
export function quote(value) {
  return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

class ImapError extends Error {
  constructor(message) {
    super(message);
    this.name = "ImapError";
  }
}

/**
 * One connection. `command()` resolves with the untagged responses of the command; each response
 * is { text, literals } where text has the literals replaced by "\0<index>".
 */
export class ImapClient {
  constructor(options) {
    this.options = options;
    this.buffer = Buffer.alloc(0);
    this.tag = 0;
    this.pending = null;
    this.untagged = [];
    this.current = null;
  }

  async connect() {
    const { host, port, secure, allowUnauthorizedCerts } = this.options;
    const tlsOptions = { servername: net.isIP(host) ? undefined : host, rejectUnauthorized: allowUnauthorizedCerts !== true };
    this.socket = await new Promise((resolve, reject) => {
      const socket = secure
        ? tls.connect({ host, port, ...tlsOptions }, () => resolve(socket))
        : net.connect({ host, port }, () => resolve(socket));
      socket.once("error", reject);
      socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new ImapError(`No answer from ${host} within ${TIMEOUT_MS / 1000} s`)));
    });
    this.attach();
    await this.expectGreeting();
    if (!secure) {
      const caps = await this.command("CAPABILITY");
      if (caps.some((line) => /\bSTARTTLS\b/i.test(line.text))) {
        await this.command("STARTTLS");
        this.detach();
        this.socket = await new Promise((resolve, reject) => {
          const upgraded = tls.connect({ socket: this.socket, ...tlsOptions }, () => resolve(upgraded));
          upgraded.once("error", reject);
        });
        this.attach();
      } else if (!this.options.allowPlain) {
        throw new ImapError("The server offers no STARTTLS; refusing to send the password in the clear");
      }
    }
  }

  attach() {
    this.onData = (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.drain();
    };
    this.onError = (error) => this.fail(error);
    this.onClose = () => this.fail(new ImapError("The server closed the connection"));
    this.socket.on("data", this.onData);
    this.socket.on("error", this.onError);
    this.socket.on("close", this.onClose);
  }

  detach() {
    this.socket.off("data", this.onData);
    this.socket.off("error", this.onError);
    this.socket.off("close", this.onClose);
  }

  fail(error) {
    const pending = this.pending ?? this.greeting;
    this.pending = null;
    this.greeting = null;
    pending?.reject(error);
  }

  expectGreeting() {
    return new Promise((resolve, reject) => {
      this.greeting = { resolve, reject };
      this.drain();
    });
  }

  /** Parses complete responses from the buffer. */
  drain() {
    for (;;) {
      // A response: a line, possibly with literals that continue it.
      let text = "";
      const literals = [];
      let offset = 0;
      let complete = false;
      for (;;) {
        const end = this.buffer.indexOf("\r\n", offset);
        if (end < 0) break;
        const line = this.buffer.subarray(offset, end).toString("utf8");
        const literal = /\{(\d+)\}$/.exec(line);
        if (!literal) {
          text += line;
          offset = end + 2;
          complete = true;
          break;
        }
        const size = Number(literal[1]);
        if (this.buffer.length < end + 2 + size) break;
        text += `${line.slice(0, literal.index)}\0${literals.length}`;
        literals.push(this.buffer.subarray(end + 2, end + 2 + size));
        offset = end + 2 + size;
      }
      if (!complete) return;
      this.buffer = this.buffer.subarray(offset);
      this.handle({ text, literals });
    }
  }

  handle(response) {
    if (this.greeting) {
      const greeting = this.greeting;
      this.greeting = null;
      if (/^\* (OK|PREAUTH)/i.test(response.text)) greeting.resolve();
      else greeting.reject(new ImapError(`Unexpected greeting: ${response.text}`));
      return;
    }
    if (response.text.startsWith("* ")) {
      this.untagged.push(response);
      return;
    }
    if (response.text.startsWith("+")) return;
    const pending = this.pending;
    if (!pending || !response.text.startsWith(`${pending.tag} `)) return;
    this.pending = null;
    const status = response.text.slice(pending.tag.length + 1);
    const untagged = this.untagged;
    this.untagged = [];
    if (/^OK\b/i.test(status)) pending.resolve(untagged);
    else pending.reject(new ImapError(`${pending.name} failed: ${status.replace(/^(NO|BAD)\s*/i, "")}`));
  }

  command(line) {
    if (this.pending) return Promise.reject(new ImapError("One command at a time"));
    this.tag += 1;
    const tag = `A${this.tag}`;
    return new Promise((resolve, reject) => {
      this.pending = { tag, name: line.split(" ")[0], resolve, reject };
      this.untagged = [];
      this.socket.write(`${tag} ${line}\r\n`);
    });
  }

  async login(user, password) {
    await this.command(`LOGIN ${quote(user)} ${quote(password)}`);
  }

  async select(mailbox) {
    const lines = await this.command(`SELECT ${quote(mailbox)}`);
    const box = { exists: 0, uidValidity: 0, uidNext: 0 };
    for (const { text } of lines) {
      const exists = /^\* (\d+) EXISTS/i.exec(text);
      if (exists) box.exists = Number(exists[1]);
      const validity = /\[UIDVALIDITY (\d+)\]/i.exec(text);
      if (validity) box.uidValidity = Number(validity[1]);
      const next = /\[UIDNEXT (\d+)\]/i.exec(text);
      if (next) box.uidNext = Number(next[1]);
    }
    return box;
  }

  async search(criteria) {
    const lines = await this.command(`UID SEARCH ${criteria}`);
    const uids = [];
    for (const { text } of lines) {
      const match = /^\* SEARCH\b(.*)$/i.exec(text);
      if (match) for (const part of match[1].trim().split(/\s+/)) if (/^\d+$/.test(part)) uids.push(Number(part));
    }
    return uids.sort((left, right) => left - right);
  }

  /** The raw messages (and flags) of these UIDs, without setting \Seen. */
  async fetch(uids) {
    if (!uids.length) return [];
    const lines = await this.command(`UID FETCH ${uids.join(",")} (UID FLAGS BODY.PEEK[])`);
    const messages = [];
    for (const { text, literals } of lines) {
      if (!/^\* \d+ FETCH/i.test(text)) continue;
      const uid = /\bUID (\d+)/i.exec(text);
      const body = /BODY\[\]\s*\0(\d+)/i.exec(text);
      if (!uid || !body) continue;
      const flags = /FLAGS \(([^)]*)\)/i.exec(text)?.[1].split(/\s+/).filter(Boolean) ?? [];
      messages.push({ uid: Number(uid[1]), flags, raw: literals[Number(body[1])] });
    }
    return messages.sort((left, right) => left.uid - right.uid);
  }

  async addFlags(uids, flags) {
    if (uids.length) await this.command(`UID STORE ${uids.join(",")} +FLAGS (${flags.join(" ")})`);
  }

  async logout() {
    try {
      await this.command("LOGOUT");
    } catch {
      // closing anyway
    }
    this.socket?.destroy();
  }
}

/** Connects, logs in, runs `work(client)`, logs out. */
export async function withImap(data, work) {
  const secure = data.secure !== false;
  const client = new ImapClient({
    host: String(data.host ?? ""),
    port: Number(data.port) || (secure ? 993 : 143),
    secure,
    allowUnauthorizedCerts: data.allowUnauthorizedCerts === true,
    allowPlain: data.allowPlain === true,
  });
  await client.connect();
  try {
    await client.login(String(data.user ?? ""), String(data.password ?? ""));
    return await work(client);
  } finally {
    await client.logout();
  }
}
