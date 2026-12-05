// A project folder's trust (GET/POST /api/project-trust): the status with the
// project's MCP servers, and trusting it, which rebuilds the folder's sessions.
import type { McpErrorResponse, McpRefusalReason, ProjectTrustResponse } from "@pi2web/shared/mcp-api-responses";
import type { ProjectTrustStatus } from "@pi2web/shared/mcp-api-types";
import { jsonRequest, readAnswer, readJsonOrThrow } from "./http";

/** The folder's trust and its `.pi/mcp.json` servers (files only). */
export async function readProjectTrust(cwd: string, signal: AbortSignal): Promise<ProjectTrustStatus> {
  return readJsonOrThrow<ProjectTrustStatus>(await fetch(`/api/project-trust?${new URLSearchParams({ cwd }).toString()}`, { signal }));
}

/** The same answer for the trust dialog, refused or not: a refusal's `reason` is what it shows. */
export async function readProjectTrustListing(cwd: string, signal: AbortSignal) {
  const response = await fetch(`/api/project-trust?${new URLSearchParams({ cwd }).toString()}`, { signal, cache: "no-store" });
  return readAnswer<ProjectTrustResponse & McpErrorResponse>(response);
}

export type TrustProjectResult =
  | { ok: true; status: ProjectTrustStatus }
  | { ok: false; error: { error: string; reason?: McpRefusalReason } };

/** Trusts the folder; a refusal keeps the route's `reason`, which the dialog translates. */
export async function trustProject(cwd: string): Promise<TrustProjectResult> {
  const { ok, status, data } = await readAnswer<ProjectTrustStatus & McpErrorResponse>(
    await fetch("/api/project-trust", jsonRequest("POST", { cwd })),
  );
  if (ok && !data.error) return { ok: true, status: data as ProjectTrustStatus };
  return { ok: false, error: { error: data.error ?? `HTTP ${status}`, ...(data.reason ? { reason: data.reason } : {}) } };
}
