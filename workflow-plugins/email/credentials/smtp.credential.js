// An SMTP account. Port 465 talks TLS from the start; other ports upgrade with STARTTLS when offered.
import { smtpTransport } from "../lib/smtp.js";

/** @type {import("../../../packages/workflow-sdk/src/types").CredentialTypeModule} */
const smtp = {
  apiVersion: 1,
  name: "smtp",
  displayName: "SMTP",
  description: "An outgoing mail server",
  properties: [
    { name: "host", displayName: "Host", type: "string", default: "", required: true, placeholder: "smtp.example.com" },
    { name: "port", displayName: "Port", type: "number", default: 465 },
    { name: "secure", displayName: "TLS from the start (port 465)", type: "boolean", default: true },
    { name: "user", displayName: "User", type: "string", default: "" },
    { name: "password", displayName: "Password", type: "string", default: "", typeOptions: { password: true } },
    { name: "from", displayName: "Default sender", type: "string", default: "", placeholder: "Pi <pi@example.com>" },
    { name: "allowUnauthorizedCerts", displayName: "Accept invalid certificates", type: "boolean", default: false },
  ],
  async test(data) {
    const transport = smtpTransport(data);
    try {
      await transport.verify();
      return { ok: true, message: "The server accepted the login" };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    } finally {
      transport.close();
    }
  },
};

export default smtp;
