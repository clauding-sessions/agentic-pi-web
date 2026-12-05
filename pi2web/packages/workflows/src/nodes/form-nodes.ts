// Form Trigger (`/form/<path>`) and the Form node (more pages and the completion screen, as
// form waits at `/form-waiting/…`): their fields, pages and submissions as items.
import { WorkflowError } from "../errors.ts";
import { normalizeFields, readFormSubmission, renderFormPage } from "../hosted/form-html.ts";
import type { HostedFormPage, NodeProperty, NodeType } from "../node-types.ts";
import type { WebhookContext, WebhookOutcome, WebhookRequestData } from "../trigger-node-types.ts";
import type { Params } from "../types.ts";
import { AUTH_PROPERTIES, BASIC_AUTH_CREDENTIAL, checkHostedAuth, FORM_ROUTE_PREFIX, htmlResponse } from "./hosted.ts";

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
