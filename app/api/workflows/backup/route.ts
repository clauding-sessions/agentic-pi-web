// [agentic-fork] POST { target, binary? } back up workflows, database and files into a new folder on
// the server (12 §8.5); the same as `pi-web workflows backup`. The target must be an allowed folder.
import { NextResponse } from "next/server";
import { existsSync } from "fs";
import { dirname, isAbsolute, resolve } from "path";
import { apiError, errorResponse, NO_STORE, readJsonBody } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    const target = typeof body.target === "string" ? body.target.trim() : "";
    if (!target || !isAbsolute(target)) return apiError("invalid_request", "target must be an absolute folder path");
    const service = getWorkflowService();
    const { getAllowedFileRoots, isExistingFilePathAllowed } = await import("@/lib/file-access");
    const roots = await getAllowedFileRoots();
    // An existing target is checked itself too: an empty folder or a link to one outside the
    // allowed roots must not receive the backup through an allowed parent.
    const destination = resolve(target);
    if (!isExistingFilePathAllowed(dirname(destination), roots) || (existsSync(destination) && !isExistingFilePathAllowed(destination, roots))) {
      return apiError("cwd_not_allowed", "Pi Web may not write there; choose a folder inside a project", 403);
    }
    const { backupWorkflows } = await import("@/lib/workflows/backup");
    const manifest = backupWorkflows(service.db, service.agentDir, target, { binary: body.binary !== false });
    service.executions.audit("backup", { data: { target } });
    return NextResponse.json({ manifest }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof Error && !(error as { code?: string }).code) return apiError("backup_failed", error.message, 409);
    return errorResponse(error);
  }
}
