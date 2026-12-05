// Hosted pages (07 §5, P6): what Form Trigger and the Form node (form-nodes.ts), Chat Trigger
// (chat-trigger.ts) and Approval (approval.ts) share: their type names, route prefixes, the page
// auth and its check. The nodes check auth, render GET pages and turn submissions into items; the
// multi-page and streaming logic lives in ../hosted/routes.ts.

import { FORM_PAGE_HEADERS, renderNotice } from "../hosted/form-html.ts";
import type { NodeProperty } from "../node-types.ts";
import type { WebhookContext, WebhookRequestData, WebhookResponse } from "../trigger-node-types.ts";
import { constantTimeEqual } from "./webhook-checks.ts";

export const FORM_TRIGGER_TYPE = "pi.formTrigger";
export const FORM_NODE_TYPE = "core.form";
export const CHAT_TRIGGER_TYPE = "pi.chatTrigger";
export const APPROVAL_NODE_TYPE = "core.approval";
/** Route prefixes in the trigger manager's table; the public URLs are /form/… and /chat/…. */
export const FORM_ROUTE_PREFIX = "form/";
export const CHAT_ROUTE_PREFIX = "chat/";

export const AUTH_PROPERTIES: NodeProperty[] = [
  {
    name: "authentication",
    displayName: "Authentication",
    type: "options",
    default: "none",
    noDataExpression: true,
    options: [
      { name: "None", value: "none" },
      { name: "Basic Auth", value: "basicAuth" },
    ],
  },
  {
    name: "authenticationNotice",
    displayName: "Anyone who knows the URL can open this page and start the workflow.",
    type: "notice",
    default: "",
    displayOptions: { show: { authentication: ["none"] } },
  },
];

export const BASIC_AUTH_CREDENTIAL = [{ name: "httpBasicAuth", required: true, displayOptions: { show: { authentication: ["basicAuth"] } } }];

/** Basic auth of a hosted page; undefined when the request may pass. */
export async function checkHostedAuth(ctx: Pick<WebhookContext, "getNodeParameter" | "getCredentials">, request: Pick<WebhookRequestData, "headers">, realm: string): Promise<WebhookResponse | undefined> {
  if (ctx.getNodeParameter<string>("authentication", "none") !== "basicAuth") return undefined;
  const data = await ctx.getCredentials("httpBasicAuth");
  const header = request.headers.authorization ?? "";
  const challenge = { status: 401, headers: { ...FORM_PAGE_HEADERS, "WWW-Authenticate": `Basic realm="${realm.replace(/"/g, "")}", charset="UTF-8"` }, body: renderNotice("Sign in", "This page needs a user name and password.").body };
  if (!/^Basic\s/i.test(header)) return challenge;
  const decoded = Buffer.from(header.replace(/^Basic\s+/i, ""), "base64").toString("utf8");
  const separator = decoded.indexOf(":");
  const user = separator === -1 ? decoded : decoded.slice(0, separator);
  const password = separator === -1 ? "" : decoded.slice(separator + 1);
  return constantTimeEqual(user, String(data.user ?? "")) && constantTimeEqual(password, String(data.password ?? "")) ? undefined : challenge;
}

export function htmlResponse(status: number, body: string): WebhookResponse {
  return { status, headers: FORM_PAGE_HEADERS, body };
}
