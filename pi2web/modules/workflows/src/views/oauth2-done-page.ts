// The page an OAuth2 sign-in popup ends on: the outcome for a person, and
// for the credential dialog through a BroadcastChannel. Not window.opener:
// the pages' Cross-Origin-Opener-Policy (same-origin) cuts the popup off from
// the dialog's window once it visits the provider; a BroadcastChannel reaches
// every window of this origin. The script is fixed (its hash goes into the
// CSP); the outcome is in data attributes.
import { createHash } from "node:crypto";

/** The channel the credential dialog listens on, and the message it gets. */
export const OAUTH2_CHANNEL = "pi-workflow-oauth2";

const DONE_SCRIPT = `const r=document.getElementById("r").dataset;new BroadcastChannel("${OAUTH2_CHANNEL}").postMessage({type:"${OAUTH2_CHANNEL}",ok:r.ok==="1",message:r.message,credentialId:r.credentialId});if(r.ok==="1")setTimeout(()=>close(),800);`;
export const DONE_SCRIPT_HASH = `sha256-${createHash("sha256").update(DONE_SCRIPT).digest("base64")}`;
export const DONE_CSP = `default-src 'none'; script-src '${DONE_SCRIPT_HASH}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export function oauth2DonePage(ok: boolean, message: string, credentialId: string): string {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${ok ? "Connected" : "Not connected"}</title>
<body style="font:15px system-ui;margin:40px"><p id="r" data-ok="${ok ? "1" : "0"}" data-message="${escapeHtml(message)}" data-credential-id="${escapeHtml(credentialId)}">${escapeHtml(message)}</p><p>You can close this window.</p>
<script>${DONE_SCRIPT}</script></body>`;
}
