// [agentic-fork] GET the project folders whose .pi/workflows the list reads | POST { cwd, trust? } add
// one (allowed; `trust: true` records the trust decision first) | DELETE { cwd } forget one; its
// files stay (01-data-model.md §1, 12 §4).
import { resolve } from "path";
import { NextResponse } from "next/server";
import { allowedProject, errorResponse, NO_STORE, readJsonBody } from "@/lib/workflows/api";
import { WorkflowError } from "@/lib/workflows/errors";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

function projectList() {
  const service = getWorkflowService();
  service.store.syncIndex();
  const counts = new Map<string, number>();
  for (const row of service.store.list({ scope: "project" })) if (row.projectCwd) counts.set(row.projectCwd, (counts.get(row.projectCwd) ?? 0) + 1);
  return service.store.projects().map((project) => ({ ...project, workflows: counts.get(project.cwd) ?? 0 }));
}

/**
 * The user trusts the folder from the Workflows page. pi's own trust route refuses a folder
 * without trust-requiring resources, but a project workflow needs an explicit decision, so the
 * decision is written to the same store (trust.json) as pi's "Trust".
 */
async function trustFolder(cwd: string, service: ReturnType<typeof getWorkflowService>): Promise<void> {
  const path = resolve(cwd.trim());
  await service.assertCwdAllowed(path);
  const [{ getProjectTrustStatus, trustProject }, rpc, { ProjectTrustStore }] = await Promise.all([
    import("@/lib/project-trust"),
    import("@/lib/rpc-manager"),
    import("@earendil-works/pi-coding-agent"),
  ]);
  const status = getProjectTrustStatus(path, service.agentDir);
  if (status.decision === true) return;
  if (status.requiresTrust) {
    if (rpc.hasBusyRpcSessionForCwd(path)) throw new WorkflowError("invalid_request", "Wait for the active session in this folder to finish before trusting it");
    trustProject(path, service.agentDir);
    await rpc.destroyRpcSessionsForCwd(path);
    return;
  }
  new ProjectTrustStore(service.agentDir).set(path, true);
}

export async function GET() {
  try {
    return NextResponse.json({ projects: projectList() }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    if (typeof body.cwd !== "string" || !body.cwd.trim()) throw new WorkflowError("invalid_request", "cwd is required");
    const service = getWorkflowService();
    if (body.trust === true) await trustFolder(body.cwd, service);
    service.store.addProject(await allowedProject(body.cwd, service));
    service.triggers.watchFiles();
    return NextResponse.json({ projects: projectList() }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const body = await readJsonBody(request);
    if (typeof body.cwd !== "string" || !body.cwd.trim()) throw new WorkflowError("invalid_request", "cwd is required");
    const service = getWorkflowService();
    const active = service.store.list({ scope: "project", projectCwd: body.cwd, active: true });
    if (active.length) throw new WorkflowError("invalid_request", `Deactivate the project's active workflows first (${active.map((row) => row.name).join(", ")})`);
    service.store.removeProject(body.cwd);
    service.triggers.watchFiles();
    return NextResponse.json({ projects: projectList() }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
