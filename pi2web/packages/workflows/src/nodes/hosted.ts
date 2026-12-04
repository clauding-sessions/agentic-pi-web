// Hosted pages (07 §5, P6): Form Trigger (`/form/<path>`), the Form node (more pages
// and the completion screen, as form waits at `/form-waiting/…`) and Chat Trigger (`/chat/<id>`).
// The nodes check auth, render GET pages and turn submissions into items; the multi-page and
// streaming logic lives in lib/workflows/hosted/routes.ts.

import { WorkflowError } from "../errors.ts";
import { workflowHost } from "../host.ts";
import { FORM_PAGE_HEADERS, normalizeFields, readFormSubmission, renderFormPage, renderNotice } from "../hosted/form-html.ts";
import type { HostedFormPage, NodeProperty, NodeType, WebhookContext, WebhookOutcome, WebhookRequestData, WebhookResponse } from "../node-types.ts";
import type { Params } from "../types.ts";
import { constantTimeEqual } from "./webhook.ts";

export const FORM_TRIGGER_TYPE = "pi.formTrigger";
export const FORM_NODE_TYPE = "core.form";
export const CHAT_TRIGGER_TYPE = "pi.chatTrigger";
export const APPROVAL_NODE_TYPE = "core.approval";
/** Route prefixes in the trigger manager's table; the public URLs are /form/… and /chat/…. */
export const FORM_ROUTE_PREFIX = "form/";
export const CHAT_ROUTE_PREFIX = "chat/";

const FIELD_TYPES = [
  { name: "Text", value: "text" },
  { name: "Long text", value: "textarea" },
  { name: "Number", value: "number" },
  { name: "Email", value: "email" },
  { name: "Password", value: "password" },
  { name: "Date", value: "date" },
  { name: "Dropdown", value: "dropdown" },
  { name: "Checkboxes", value: "checkbox" },
  { name: "File", value: "file" },
];

function formFieldsProperty(displayOptions?: NodeProperty["displayOptions"]): NodeProperty {
  return {
    name: "formFields",
    displayName: "Form fields",
    type: "fixedCollection",
    typeOptions: { multipleValues: true },
    default: { values: [{ fieldLabel: "Name", fieldType: "text", requiredField: true }] },
    ...(displayOptions ? { displayOptions } : {}),
    options: [{
      name: "values",
      displayName: "Field",
      type: "collection",
      default: {},
      options: [
        { name: "fieldLabel", displayName: "Label", type: "string", default: "" },
        { name: "fieldName", displayName: "Key in the output", type: "string", default: "", hint: "Empty: the label" },
        { name: "fieldType", displayName: "Type", type: "options", default: "text", options: FIELD_TYPES },
        { name: "requiredField", displayName: "Required", type: "boolean", default: false },
        { name: "placeholder", displayName: "Placeholder", type: "string", default: "" },
        { name: "fieldOptions", displayName: "Choices (one per line)", type: "string", default: "", typeOptions: { rows: 3 } },
        { name: "multiselect", displayName: "Several choices or files", type: "boolean", default: false },
        { name: "defaultValue", displayName: "Default value", type: "string", default: "" },
        { name: "acceptFileTypes", displayName: "Accepted file types", type: "string", default: "", placeholder: ".pdf, image/*" },
      ],
    }],
  };
}

const AUTH_PROPERTIES: NodeProperty[] = [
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

const BASIC_AUTH_CREDENTIAL = [{ name: "httpBasicAuth", required: true, displayOptions: { show: { authentication: ["basicAuth"] } } }];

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

/** The Form Trigger's own page. */
export function triggerFormPage(params: Params): HostedFormPage {
  return {
    title: String(params.formTitle ?? "Form").trim() || "Form",
    ...(params.formDescription ? { description: String(params.formDescription) } : {}),
    buttonLabel: String(params.buttonLabel ?? "Submit").trim() || "Submit",
    fields: normalizeFields(params.formFields),
  };
}

/** The Form node's page (operation `page`). */
export function nodeFormPage(get: <T>(name: string, fallback?: T) => T): HostedFormPage {
  return {
    title: String(get("formTitle", "Form")).trim() || "Form",
    ...(get("formDescription", "") ? { description: String(get("formDescription", "")) } : {}),
    buttonLabel: String(get("buttonLabel", "Submit")).trim() || "Submit",
    fields: normalizeFields(get("formFields", {})),
  };
}

function htmlResponse(status: number, body: string): WebhookResponse {
  return { status, headers: FORM_PAGE_HEADERS, body };
}

async function handleFormRequest(ctx: WebhookContext, request: WebhookRequestData): Promise<WebhookOutcome> {
  const denied = await checkHostedAuth(ctx, request, "Form");
  if (denied) return { reject: denied };
  const params: Params = {
    formTitle: ctx.getNodeParameter("formTitle", "Form"),
    formDescription: ctx.getNodeParameter("formDescription", ""),
    buttonLabel: ctx.getNodeParameter("buttonLabel", "Submit"),
    formFields: ctx.getNodeParameter("formFields", {}),
  };
  const form = triggerFormPage(params);
  if (request.method === "GET" || request.method === "HEAD") return { reject: htmlResponse(200, renderFormPage(form)) };
  const submission = await readFormSubmission(form.fields, request.headers["content-type"] ?? "", request.rawBody, {
    submittedAt: new Date().toISOString(),
    formMode: request.executionMode === "test" ? "test" : "production",
  });
  if ("error" in submission) return { reject: htmlResponse(422, renderFormPage(form, { error: submission.error, values: submission.values })) };
  return { items: [submission.item] };
}

export const formTrigger: NodeType = {
  apiVersion: 1,
  name: "formTrigger",
  displayName: "Form Trigger",
  description: "Starts the workflow when a hosted form is submitted",
  icon: "builtin:form",
  group: ["trigger"],
  aliases: ["form", "survey", "submission", "human"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [{ type: "main" }],
  properties: [
    { name: "path", displayName: "Path", type: "string", default: "", noDataExpression: true, placeholder: "feedback", hint: "Empty: the node's webhook id. The form lives at /form/<path>" },
    { name: "formTitle", displayName: "Form title", type: "string", default: "Form", noDataExpression: true },
    { name: "formDescription", displayName: "Description", type: "string", default: "", noDataExpression: true, typeOptions: { rows: 3 } },
    formFieldsProperty(),
    { name: "buttonLabel", displayName: "Button label", type: "string", default: "Submit", noDataExpression: true },
    {
      name: "responseMode",
      displayName: "Show the completion",
      type: "options",
      default: "onReceived",
      noDataExpression: true,
      options: [
        { name: "When the form is submitted", value: "onReceived" },
        { name: "When the workflow finishes", value: "lastNode" },
        { name: "Using a Respond to Webhook node", value: "responseNode" },
      ],
      hint: "A Form node later in the workflow always shows its pages and its completion",
    },
    { name: "completionType", displayName: "Completion", type: "options", default: "message", noDataExpression: true, displayOptions: { hide: { responseMode: ["responseNode"] } }, options: [
      { name: "Show a message", value: "message" },
      { name: "Redirect to a URL", value: "redirect" },
    ] },
    { name: "completionTitle", displayName: "Completion title", type: "string", default: "Thank you", noDataExpression: true, displayOptions: { show: { completionType: ["message"] }, hide: { responseMode: ["responseNode"] } } },
    { name: "completionMessage", displayName: "Completion message", type: "string", default: "Your answer was sent.", noDataExpression: true, typeOptions: { rows: 2 }, displayOptions: { show: { completionType: ["message"] }, hide: { responseMode: ["responseNode"] } } },
    { name: "redirectUrl", displayName: "Redirect URL", type: "string", default: "", noDataExpression: true, placeholder: "https://example.com/thanks", displayOptions: { show: { completionType: ["redirect"] }, hide: { responseMode: ["responseNode"] } } },
    ...AUTH_PROPERTIES,
  ],
  credentials: BASIC_AUTH_CREDENTIAL,
  trigger: {
    async manualTrigger(ctx) {
      const form = triggerFormPage({ formFields: ctx.getNodeParameter("formFields", {}) });
      const json: Record<string, unknown> = {};
      for (const field of form.fields) json[field.name] = field.type === "number" ? 0 : field.type === "checkbox" ? (field.options?.length ?? 0) > 1 ? [] : false : field.defaultValue ?? "";
      return [{ json: { ...json, submittedAt: new Date().toISOString(), formMode: "test" } }];
    },
  },
  webhook: {
    methods: () => ["GET", "POST"],
    path(node, params) {
      const path = typeof params.path === "string" ? params.path.trim().replace(/^\/+|\/+$/g, "") : "";
      return `${FORM_ROUTE_PREFIX}${path || node.webhookId || node.id}`;
    },
    responseMode: (params) => (params.responseMode === "lastNode" || params.responseMode === "responseNode" ? params.responseMode : "onReceived"),
    handle: handleFormRequest,
  },
};

export const formNode: NodeType = {
  apiVersion: 1,
  name: "form",
  displayName: "Form",
  description: "Shows another page of a hosted form, or its completion screen",
  icon: "builtin:form",
  group: ["human"],
  aliases: ["form page", "approval", "human in the loop", "next page", "form ending"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  properties: [
    {
      name: "operation",
      displayName: "Page type",
      type: "options",
      default: "page",
      noDataExpression: true,
      options: [
        { name: "Next form page", value: "page", description: "Waits until the page is submitted" },
        { name: "Form ending", value: "completion", description: "The screen after the last page" },
      ],
    },
    { name: "formTitle", displayName: "Page title", type: "string", default: "Form", displayOptions: { show: { operation: ["page"] } } },
    { name: "formDescription", displayName: "Description", type: "string", default: "", typeOptions: { rows: 3 }, displayOptions: { show: { operation: ["page"] } } },
    formFieldsProperty({ show: { operation: ["page"] } }),
    { name: "buttonLabel", displayName: "Button label", type: "string", default: "Submit", displayOptions: { show: { operation: ["page"] } } },
    {
      name: "pageNotice",
      displayName: "Without a Form Trigger, send $execution.resumeFormUrl to whoever should fill in this page (for example with Pi Notify).",
      type: "notice",
      default: "",
      displayOptions: { show: { operation: ["page"] } },
    },
    { name: "completionType", displayName: "Completion", type: "options", default: "message", displayOptions: { show: { operation: ["completion"] } }, options: [
      { name: "Show a message", value: "message" },
      { name: "Redirect to a URL", value: "redirect" },
    ] },
    { name: "completionTitle", displayName: "Title", type: "string", default: "Thank you", displayOptions: { show: { operation: ["completion"], completionType: ["message"] } } },
    { name: "completionMessage", displayName: "Message", type: "string", default: "", typeOptions: { rows: 3 }, displayOptions: { show: { operation: ["completion"], completionType: ["message"] } } },
    { name: "redirectUrl", displayName: "Redirect URL", type: "string", default: "", placeholder: "https://example.com/thanks", displayOptions: { show: { operation: ["completion"], completionType: ["redirect"] } } },
  ],
  async execute(ctx) {
    const input = ctx.getInputData();
    const operation = ctx.getNodeParameter<string>("operation", 0, "page");
    if (operation === "completion") {
      const title = String(ctx.getNodeParameter<string>("completionTitle", 0, "Thank you"));
      const message = String(ctx.getNodeParameter<string>("completionMessage", 0, ""));
      const redirectUrl = ctx.getNodeParameter<string>("completionType", 0, "message") === "redirect" ? String(ctx.getNodeParameter<string>("redirectUrl", 0, "") ?? "").trim() : "";
      if (redirectUrl && !/^https?:\/\//i.test(redirectUrl)) throw new WorkflowError("invalid_parameter", "The redirect URL must start with http:// or https://");
      return [(input.length ? input : [{ json: {} }]).map((item, index) => ({ json: { ...item.json, formCompletion: { title, message, ...(redirectUrl ? { redirectUrl } : {}) } }, pairedItem: { item: index } }))];
    }
    const resumed = ctx.getResumeData();
    if (resumed) {
      if (resumed.timeout) throw new WorkflowError("form_not_submitted", "The form page was not submitted in time");
      return [(resumed.items ?? []).map((item) => ({ ...item, pairedItem: { item: 0 } }))];
    }
    if (ctx.execution.dryRun) return [input];
    const form = nodeFormPage((name, fallback) => ctx.getNodeParameter(name, 0, fallback));
    if (!form.fields.length) throw new WorkflowError("invalid_parameter", "The form page has no fields");
    return ctx.putExecutionToWait({ webhook: { method: "POST", responseMode: "lastNode" }, form, reason: "form" });
  },
};

async function handleChatRequest(ctx: WebhookContext, request: WebhookRequestData): Promise<WebhookOutcome> {
  const denied = await checkHostedAuth(ctx, request, "Chat");
  if (denied) return { reject: denied };
  // The page itself and the streaming are the route's (lib/workflows/hosted/routes.ts).
  if (request.method !== "POST") return { reject: { status: 405, body: { message: "POST a message" } } };
  let body: { sessionId?: unknown; chatInput?: unknown; action?: unknown };
  try {
    body = JSON.parse(request.rawBody.toString("utf8") || "{}");
  } catch {
    return { reject: { status: 400, body: { message: "The body must be JSON" } } };
  }
  const sessionId = typeof body.sessionId === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(body.sessionId) ? body.sessionId : undefined;
  const chatInput = typeof body.chatInput === "string" ? body.chatInput.trim() : "";
  if (!sessionId) return { reject: { status: 400, body: { message: "sessionId must be 8 to 80 letters, digits, _ or -" } } };
  if (!chatInput) return { reject: { status: 400, body: { message: "chatInput must not be empty" } } };
  if (chatInput.length > 32_000) return { reject: { status: 413, body: { message: "The message is too long" } } };
  return { items: [{ json: { sessionId, action: "sendMessage", chatInput } }] };
}

export const chatTrigger: NodeType = {
  apiVersion: 1,
  name: "chatTrigger",
  displayName: "Chat Trigger",
  description: "Starts the workflow for each message in a hosted chat",
  icon: "builtin:chat",
  group: ["trigger"],
  aliases: ["chat", "chatbot", "conversation", "message"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [{ type: "main" }],
  properties: [
    {
      name: "mode",
      displayName: "Mode",
      type: "options",
      default: "hosted",
      noDataExpression: true,
      options: [
        { name: "Hosted chat page", value: "hosted", description: "A page at /chat/<id>" },
        { name: "Embedded", value: "embedded", description: "Only the message endpoint, for your own page (CORS)" },
      ],
    },
    { name: "title", displayName: "Title", type: "string", default: "Chat", noDataExpression: true, displayOptions: { show: { mode: ["hosted"] } } },
    { name: "initialMessage", displayName: "Greeting", type: "string", default: "Hi! How can I help?", noDataExpression: true, typeOptions: { rows: 2 }, displayOptions: { show: { mode: ["hosted"] } } },
    { name: "placeholder", displayName: "Input placeholder", type: "string", default: "Type a message…", noDataExpression: true, displayOptions: { show: { mode: ["hosted"] } } },
    {
      name: "memoryHint",
      displayName: "Give the agent Session mode \"persistent\" with the memory key {{ $json.sessionId }} so that it remembers the conversation.",
      type: "notice",
      default: "",
    },
    ...AUTH_PROPERTIES,
    {
      name: "options",
      displayName: "Options",
      type: "collection",
      default: {},
      options: [
        { name: "allowedOrigins", displayName: "Allowed origins (CORS)", type: "string", default: "", placeholder: "https://example.com" },
        { name: "rateLimitPerMinute", displayName: "Messages per minute", type: "number", default: 30, typeOptions: { minValue: 1 } },
        { name: "responseField", displayName: "Answer field of the last node", type: "string", default: "", placeholder: "text", hint: "Empty: text, output, answer or message" },
      ],
    },
  ],
  credentials: BASIC_AUTH_CREDENTIAL,
  trigger: {
    async manualTrigger() {
      return [{ json: { sessionId: "test-session", action: "sendMessage", chatInput: "Hello" } }];
    },
  },
  webhook: {
    methods: () => ["GET", "POST"],
    path: (node) => `${CHAT_ROUTE_PREFIX}${node.webhookId || node.id}`,
    responseMode: () => "lastNode",
    handle: handleChatRequest,
  },
};


const APPROVAL_UNIT_MS: Record<string, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };

/** Send and Wait for Approval (05, human in the loop): a push with a page to approve or reject; two outputs. */
export const approvalNode: NodeType = {
  apiVersion: 1,
  name: "approval",
  displayName: "Send and Wait for Approval",
  description: "Asks a person to approve or reject, then goes on on the matching output",
  icon: "builtin:check",
  group: ["human"],
  aliases: ["approval", "approve", "human in the loop", "confirm", "review", "sign off"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }, { type: "main" }],
  outputNames: ["approved", "rejected"],
  properties: [
    { name: "title", displayName: "Title", type: "string", default: "Approval needed" },
    { name: "message", displayName: "Message", type: "string", default: "", typeOptions: { rows: 4 }, placeholder: "What should be approved?" },
    { name: "approveLabel", displayName: "Approve button", type: "string", default: "Approve" },
    { name: "rejectLabel", displayName: "Reject button", type: "string", default: "Reject" },
    { name: "sendPush", displayName: "Send a push notification with the link", type: "boolean", default: true, hint: "The link is also $execution.resumeFormUrl, to send it another way" },
    { name: "limitWaitTime", displayName: "Limit the wait time", type: "boolean", default: false },
    { name: "resumeAmount", displayName: "Reject after", type: "number", default: 1, displayOptions: { show: { limitWaitTime: [true] } } },
    { name: "resumeUnit", displayName: "Unit", type: "options", default: "days", displayOptions: { show: { limitWaitTime: [true] } }, options: [
      { name: "Minutes", value: "minutes" },
      { name: "Hours", value: "hours" },
      { name: "Days", value: "days" },
    ] },
  ],
  async execute(ctx) {
    const input = ctx.getInputData();
    const items = input.length ? input : [{ json: {} }];
    const resumed = ctx.getResumeData();
    if (resumed) {
      const decision = resumed.timeout ? "timeout" : String(resumed.items?.[0]?.json.__decision ?? "");
      const approved = decision === "approve";
      const out = items.map((item, index) => ({ json: { ...item.json, approved, decision, decidedAt: new Date().toISOString() }, pairedItem: { item: index } }));
      return approved ? [out, []] : [[], out];
    }
    if (ctx.execution.dryRun) return [items.map((item, index) => ({ json: { ...item.json, approved: true, decision: "dryRun" }, pairedItem: { item: index } })), []];
    const title = String(ctx.getNodeParameter<string>("title", 0, "Approval needed")).trim() || "Approval needed";
    const message = String(ctx.getNodeParameter<string>("message", 0, ""));
    if (ctx.getNodeParameter<boolean>("sendPush", 0, true) && ctx.execution.resumeFormUrl) {
      const { notify } = workflowHost();
      const delivered = notify ? await notify({ title, body: message.slice(0, 300) || ctx.workflow.name, url: ctx.execution.resumeFormUrl, tag: `pi-approval:${ctx.execution.id}:${ctx.node.name}` }) : 0;
      if (delivered === 0) ctx.addHint("No device receives push notifications yet; send $execution.resumeFormUrl another way", "warning");
      if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(ctx.execution.resumeFormUrl)) ctx.addHint("The link points to this computer only: set the public URL in Workflows › Settings (or P2W_PUBLIC_URL) so it opens on other devices", "warning");
    }
    const limit = ctx.getNodeParameter<boolean>("limitWaitTime", 0, false);
    const amount = Math.max(0, Number(ctx.getNodeParameter<number>("resumeAmount", 0, 1)));
    const unit = APPROVAL_UNIT_MS[ctx.getNodeParameter<string>("resumeUnit", 0, "days")] ?? 86_400_000;
    return ctx.putExecutionToWait({
      ...(limit ? { waitTill: new Date(Date.now() + amount * unit).toISOString() } : {}),
      webhook: { method: "POST", responseMode: "lastNode" },
      form: {
        title,
        ...(message ? { description: message } : {}),
        buttonLabel: String(ctx.getNodeParameter<string>("approveLabel", 0, "Approve")),
        fields: [],
        buttons: [
          { label: String(ctx.getNodeParameter<string>("approveLabel", 0, "Approve")) || "Approve", value: "approve" },
          { label: String(ctx.getNodeParameter<string>("rejectLabel", 0, "Reject")) || "Reject", value: "reject" },
        ],
      },
      reason: "approval",
    });
  },
};

export const HOSTED_TRIGGER_NODES: readonly NodeType[] = [formTrigger, chatTrigger];
