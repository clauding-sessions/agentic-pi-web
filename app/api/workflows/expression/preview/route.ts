// [agentic-fork] POST { workflow, nodeName, expression, itemIndex?, runData? } evaluate an expression
// for the editor's preview (03-expressions.md §5) against the editor's run data or pin data.
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE, readJsonBody } from "@/lib/workflows/api";
import { WorkflowRunner } from "@/lib/workflows/engine/runner";
import { checkWorkflowStructure } from "@/lib/workflows/schema";
import { getWorkflowService } from "@/lib/workflows/service";
import type { RunData, WorkflowFile } from "@/lib/workflows/types";

export const dynamic = "force-dynamic";

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (value instanceof Date) return "date";
  return typeof value;
}

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    if (typeof body.expression !== "string" || typeof body.nodeName !== "string") return apiError("invalid_request", "expression and nodeName are required");
    if (!body.workflow || typeof body.workflow !== "object") return apiError("invalid_request", "workflow is required");
    const workflow = { ...(body.workflow as WorkflowFile), schemaVersion: 1 as const };
    const structural = checkWorkflowStructure(workflow);
    if (structural.length) return apiError("validation_failed", structural[0].message, 422, { issues: structural });
    const service = getWorkflowService();
    const settings = service.settings.get();
    const runner = new WorkflowRunner({
      executionId: "preview",
      workflow,
      mode: "manual",
      registry: service.registry,
      pinData: workflow.pinData ?? {},
      statics: { timezone: workflow.settings.timezone ?? settings.timezone, vars: service.settings.variableMap(), env: {} },
    });
    const expression = body.expression.startsWith("=") ? body.expression : `=${body.expression}`;
    const itemIndex = typeof body.itemIndex === "number" && body.itemIndex >= 0 ? Math.floor(body.itemIndex) : 0;
    try {
      const value = runner.previewExpression(body.nodeName, expression, (body.runData ?? {}) as RunData, itemIndex);
      return NextResponse.json({ ok: true, value: value === undefined ? null : value, type: typeOf(value) }, { headers: NO_STORE });
    } catch (error) {
      return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { headers: NO_STORE });
    }
  } catch (error) {
    return errorResponse(error);
  }
}
