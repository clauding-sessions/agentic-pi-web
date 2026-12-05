// [agentic-fork] The addresses of a webhook node (09-ui.md §6): its path, methods and the test and
// production URLs. A chat lives at /chat/<webhook id>, a form at /form/<path> (P6).
import type { WorkflowNode } from "@/lib/workflows/types";

export interface WebhookAddress {
  path: string;
  methods: string[];
  baseUrl: string;
  testUrl: string;
  productionUrl: string;
  /** Hosted form and chat pages have their own addresses (P6); a link opens them. */
  hosted?: boolean;
}

export function webhookAddress(node: Pick<WorkflowNode, "id" | "type" | "parameters" | "webhookId">, baseUrl: string): WebhookAddress {
  const rawPath = typeof node.parameters.path === "string" ? node.parameters.path.trim() : "";
  const chat = node.type === "pi.chatTrigger";
  const form = node.type === "pi.formTrigger";
  const path = ((chat ? "" : rawPath) || node.webhookId || node.id).split("/").filter(Boolean).join("/");
  const raw = node.parameters.httpMethod;
  const methods = chat || form ? ["GET", "POST"] : (Array.isArray(raw) ? raw : [raw ?? "POST"]).map((method) => String(method).toUpperCase());
  const prefix = chat ? "chat" : form ? "form" : "webhook";
  return {
    path,
    methods: methods.length ? methods : ["POST"],
    baseUrl,
    testUrl: `${baseUrl}/${prefix}-test/${path}`,
    productionUrl: `${baseUrl}/${prefix}/${path}`,
    ...(chat || form ? { hosted: true } : {}),
  };
}
