// [agentic-fork] GET the bundled workflow templates (P6): id, name, description, category, node types.
import { NextResponse } from "next/server";
import { NO_STORE } from "@/lib/workflows/api";
import { WORKFLOW_TEMPLATES } from "@/lib/workflows/templates";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    templates: WORKFLOW_TEMPLATES.map((template) => ({
      id: template.id,
      name: template.name,
      description: template.description,
      category: template.category,
      nodeTypes: [...new Set(template.nodes.map((node) => node.type))],
      nodeCount: template.nodes.length,
    })),
  }, { headers: NO_STORE });
}
