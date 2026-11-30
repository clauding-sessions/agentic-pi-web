// [agentic-fork] GET ?cwd= the agent profiles a workflow can use (08-api.md §4) | POST { scope, cwd?,
// profile } save one ("Save as agent profile", 06 §2), through the same saveSubagentProfile() the
// Agents settings use, so chat and workflows share one list.
import { NextResponse } from "next/server";
import { homedir } from "os";
import { apiError, errorResponse, NO_STORE, readJsonBody } from "@/lib/workflows/api";
import type { SubagentProfile } from "@/lib/subagents";

export const dynamic = "force-dynamic";

export interface AgentCatalogEntry {
  name: string;
  displayName: string;
  description: string;
  color?: string;
  scope: SubagentProfile["scope"];
  model?: string;
  thinking?: string;
  skills?: string[];
  mcp: boolean;
  tools: string[];
}

async function profileCwd(raw: string | null): Promise<string> {
  const cwd = raw?.trim();
  if (!cwd) return homedir();
  const { getAllowedFileRoots, isExistingFilePathAllowed } = await import("@/lib/file-access");
  return isExistingFilePathAllowed(cwd, await getAllowedFileRoots()) ? cwd : homedir();
}

export async function GET(request: Request) {
  try {
    const cwd = await profileCwd(new URL(request.url).searchParams.get("cwd"));
    const { listSubagentProfiles } = await import("@/lib/subagents");
    const profiles: AgentCatalogEntry[] = listSubagentProfiles(cwd).filter((profile) => profile.enabled).map((profile) => ({
      name: profile.name,
      displayName: profile.displayName,
      description: profile.description,
      ...(profile.color ? { color: profile.color } : {}),
      scope: profile.scope,
      ...(profile.model ? { model: profile.model } : {}),
      ...(profile.thinking ? { thinking: profile.thinking } : {}),
      ...(profile.skills ? { skills: profile.skills } : {}),
      mcp: profile.mcp === "on",
      tools: profile.tools,
    }));
    return NextResponse.json({ profiles }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request, 1024 * 1024);
    const scope = body.scope === "project" ? "project" : "global";
    const cwd = typeof body.cwd === "string" ? body.cwd : "";
    if (scope === "project" && !cwd) return apiError("invalid_request", "A project profile needs the project folder");
    const profile = body.profile as Omit<SubagentProfile, "scope" | "filePath"> | undefined;
    if (!profile || typeof profile.name !== "string" || !profile.name.trim()) return apiError("invalid_request", "profile.name is required");
    const { listSubagentProfileSources, saveSubagentProfile } = await import("@/lib/subagents");
    const base = scope === "project" ? cwd : await profileCwd(cwd || null);
    if (listSubagentProfileSources(base).some((existing) => existing.name === profile.name.trim() && existing.scope === scope)) {
      return apiError("profile_exists", `An agent profile named "${profile.name}" exists`, 409);
    }
    const defaults: Omit<SubagentProfile, "scope" | "filePath"> = {
      name: profile.name.trim(),
      displayName: profile.name,
      description: profile.name,
      systemPrompt: "",
      tools: ["read", "bash", "edit", "write", "grep", "find", "ls"],
      loadSkills: true,
      loadExtensions: true,
      inheritContext: false,
      runInBackground: false,
      promptMode: "append",
      enabled: true,
    };
    const saved = saveSubagentProfile(base, scope, { ...defaults, ...profile, name: defaults.name });
    return NextResponse.json({ profile: { name: saved.name, scope: saved.scope } }, { status: 201, headers: NO_STORE });
  } catch (error) {
    if (error instanceof Error && !(error as { code?: string }).code) return apiError("invalid_request", error.message);
    return errorResponse(error);
  }
}
