// [agentic-fork] The route handlers of /webhook/* and /webhook-test/* (07 §4): every method.

import { getWorkflowService } from "../service";
import { handleWebhook } from "./webhook-router";

type Context = { params: Promise<{ path?: string[] }> };

export function webhookHandlers(kind: "production" | "test") {
  const handler = async (request: Request, { params }: Context): Promise<Response> => {
    const { path = [] } = await params;
    try {
      const service = getWorkflowService();
      await service.started;
      return await handleWebhook(service, request, kind, path);
    } catch (error) {
      console.error("[pi-web:workflow] webhook failed:", error instanceof Error ? error.message : error);
      return Response.json({ code: "manager_unavailable", message: "Workflows are not available" }, { status: 503, headers: { "Retry-After": "30" } });
    }
  };
  return { GET: handler, POST: handler, PUT: handler, PATCH: handler, DELETE: handler, HEAD: handler, OPTIONS: handler };
}
