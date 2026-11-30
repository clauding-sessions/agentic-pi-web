// [agentic-fork] GET scheduler/queue status for Docker health checks (08-api.md §6). Reachable
// without the web password; proxy.ts marks whether the caller logged in, and an anonymous
// caller gets only { status }.
import { NextResponse } from "next/server";
import { statSync } from "fs";
import { NO_STORE } from "@/lib/workflows/api";
import { workflowsDbPath } from "@/lib/workflows/paths";
import { getWorkflowService, workflowHealthStatus } from "@/lib/workflows/service";
import { unprotectedHost } from "@/lib/workflows/triggers/manager";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const authenticated = request.headers.get("x-pi-web-authenticated") === "1";
  let status = "error";
  try {
    const service = getWorkflowService();
    status = workflowHealthStatus(service);
    const httpStatus = status === "ready" || status === "passive" ? 200 : 503;
    if (!authenticated) return NextResponse.json({ status }, { status: httpStatus, headers: NO_STORE });
    const counts = service.executions.countByStatus();
    let dbSizeBytes = 0;
    try {
      dbSizeBytes = statSync(workflowsDbPath(service.agentDir)).size;
    } catch {
      dbSizeBytes = 0;
    }
    return NextResponse.json({
      status,
      running: service.manager.runningCount,
      queued: service.manager.queuedCount,
      waiting: counts.waiting,
      dbSizeBytes,
      pid: process.pid,
      ...(service.triggers.lockOwnerPid !== undefined ? { lockOwnerPid: service.triggers.lockOwnerPid } : {}),
      ...(service.triggers.nextDue(1)[0] ? { nextTriggerAt: service.triggers.nextDue(1)[0].nextDueAt } : {}),
      credentialKey: service.credentials.keyStatus(),
      ...(unprotectedHost() ? { unprotectedHost: unprotectedHost() } : {}),
    }, { status: httpStatus, headers: NO_STORE });
  } catch (error) {
    if ((error as { name?: string }).name === "MigrationError") status = "migration_failed";
    console.error("[workflow] health check failed:", error instanceof Error ? error.message : error);
    return NextResponse.json({ status }, { status: 503, headers: NO_STORE });
  }
}
