// [agentic-fork] POST { nodeType, method, parameters, cwd? } dynamic parameter options (08-api.md §4).
// `projects` and `workflows` (those with an Execute Workflow Trigger); models come from GET /api/models, which already scopes and orders them.
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE, readJsonBody } from "@/lib/workflows/api";
import { projectOptions } from "@/lib/workflows/editor-helpers";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    switch (body.method) {
      case "projects":
        return NextResponse.json({ options: await projectOptions() }, { headers: NO_STORE });
      case "workflows": {
        const { getWorkflowService } = await import("@/lib/workflows/service");
        const service = getWorkflowService();
        const options = service.store.list()
          .filter((row) => row.triggerTypes.includes("pi.executeWorkflowTrigger"))
          .map((row) => ({ name: row.name, value: row.id, description: row.id }));
        return NextResponse.json({ options }, { headers: NO_STORE });
      }
      case "agentProfiles": {
        const { listSubagentProfiles } = await import("@/lib/subagents");
        const { homedir } = await import("os");
        const cwd = typeof body.cwd === "string" && body.cwd ? body.cwd : homedir();
        const options = listSubagentProfiles(cwd).filter((profile) => profile.enabled)
          .map((profile) => ({ name: profile.displayName, value: profile.name, description: `${profile.description}${profile.model ? ` · ${profile.model}` : ""}` }));
        return NextResponse.json({ options }, { headers: NO_STORE });
      }
      case "skills": {
        // The skills a session in this folder discovers (the same list as Settings › Skills).
        const { loadSkillsWithInstallInfo } = await import("@/lib/skills-service");
        const { homedir } = await import("os");
        const cwd = typeof body.cwd === "string" && body.cwd ? body.cwd : homedir();
        const skills = await loadSkillsWithInstallInfo(cwd).then((result) => result.skills).catch(() => []);
        return NextResponse.json({ options: skills.map((skill) => ({ name: skill.name, value: skill.name, ...(skill.description ? { description: skill.description } : {}) })) }, { headers: NO_STORE });
      }
      case "mcpServers": {
        const { readMcpServerNames } = await import("@/lib/workflows/editor-helpers");
        return NextResponse.json({ options: readMcpServerNames(typeof body.cwd === "string" ? body.cwd : undefined).map((name) => ({ name, value: name })) }, { headers: NO_STORE });
      }
      case "sessions": {
        const { listAllSessions } = await import("@/lib/session-reader");
        const sessions = (await listAllSessions({ allowStale: true })).slice(0, 200);
        return NextResponse.json({ options: sessions.map((session) => ({ name: session.name || session.firstMessage?.slice(0, 60) || session.id, value: session.id, description: session.cwd })) }, { headers: NO_STORE });
      }
      default:
        return apiError("invalid_request", `Unknown options method "${String(body.method)}"`);
    }
  } catch (error) {
    return errorResponse(error);
  }
}
