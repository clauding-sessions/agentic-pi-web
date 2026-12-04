// An IMAP account for the Email Trigger.
import { withImap } from "../lib/imap.js";

/** @type {import("../../../packages/workflow-sdk/src/types").CredentialTypeModule} */
const imap = {
  apiVersion: 1,
  name: "imap",
  displayName: "IMAP",
  description: "An incoming mail server",
  properties: [
    { name: "host", displayName: "Host", type: "string", default: "", required: true, placeholder: "imap.example.com" },
    { name: "port", displayName: "Port", type: "number", default: 993 },
    { name: "secure", displayName: "TLS from the start (port 993)", type: "boolean", default: true },
    { name: "user", displayName: "User", type: "string", default: "", required: true },
    { name: "password", displayName: "Password", type: "string", default: "", required: true, typeOptions: { password: true } },
    { name: "allowUnauthorizedCerts", displayName: "Accept invalid certificates", type: "boolean", default: false },
  ],
  async test(data) {
    try {
      const box = await withImap(data, async (client) => client.select("INBOX"));
      return { ok: true, message: `Logged in; INBOX holds ${box.exists} message(s)` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  },
};

export default imap;
