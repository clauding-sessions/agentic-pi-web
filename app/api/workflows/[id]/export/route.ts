// [agentic-fork] GET ?format=n8n (default) | pi — the workflow as a JSON file (08 §2); credentials
// only as { id, name }. The n8n format maps types and sub-node ports back where n8n has them.
import { apiError, errorResponse } from "@/lib/workflows/api";
import { exportToN8n } from "@/lib/workflows/import/n8n";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const format = new URL(request.url).searchParams.get("format") ?? "n8n";
    if (format !== "n8n" && format !== "pi") return apiError("invalid_request", "format must be n8n or pi");
    const service = getWorkflowService();
    const workflow = service.store.require(id);
    const nodes = workflow.nodes.map((node) => ({
      ...node,
      ...(node.credentials ? { credentials: Object.fromEntries(Object.entries(node.credentials).map(([key, value]) => [key, { id: value.id, name: value.name }])) } : {}),
    }));
    let body: unknown;
    let unmapped: string[] = [];
    if (format === "n8n") {
      const exported = exportToN8n({ name: workflow.name, nodes: nodes as never, connections: workflow.connections as never, settings: workflow.settings as never, tags: workflow.tags });
      body = exported.workflow;
      unmapped = exported.unmapped;
    } else {
      const { staticData: _staticData, ...rest } = workflow;
      void _staticData;
      body = { ...rest, nodes, active: false };
    }
    const file = `${workflow.name.replace(/[^\w.-]+/g, "_") || "workflow"}${format === "n8n" ? ".n8n" : ""}.json`;
    service.executions.audit("workflow_exported", { workflowId: id, data: { format } });
    return new Response(`${JSON.stringify(body, null, 2)}\n`, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${file}"`,
        "Cache-Control": "no-store",
        ...(unmapped.length ? { "X-Pi-Unmapped-Types": unmapped.join(",") } : {}),
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
