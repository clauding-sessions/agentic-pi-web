// What the trust dialog knows about a project's `.pi/mcp.json` and its trust, from one GET /api/project-trust answer,
// and why Trust is no longer offered once the folder's trust changed.

import type { McpErrorResponse, McpRefusalReason, ProjectMcpListing, ProjectTrustResponse } from "@pi2web/shared/mcp-api-responses";
import type { ProjectTrustStatus } from "@pi2web/shared/mcp-api-types";
/** How long the dialog waits for the listing before it stops holding Trust back. */
export const MCP_LISTING_TIMEOUT_MS = 10_000;

/** Why trusting failed: a route refusal carries its `reason`; a network failure has none. */
export interface ProjectTrustFailure {
  error: string;
  reason?: McpRefusalReason;
}

/** What the dialog knows about the project's `.pi/mcp.json`, and its trust as the same answer read it. */
export type ProjectTrustMcpListing =
  | { state: "loading" }
  | { state: "failed"; error?: string; reason?: McpRefusalReason; timedOut?: boolean }
  | {
      state: "loaded";
      listing: ProjectMcpListing;
      /** Absent when `trust.json` could not be read; see `statusError`. */
      status?: ProjectTrustStatus;
      statusError?: string;
    };

function trustStatusFrom(data: ProjectTrustResponse): ProjectTrustStatus {
  const status: ProjectTrustStatus = {
    requiresTrust: data.requiresTrust,
    trusted: data.trusted,
    decision: data.decision,
    inherited: data.inherited,
  };
  if (data.decisionPath !== undefined) status.decisionPath = data.decisionPath;
  if (data.decisionError !== undefined) status.decisionError = data.decisionError;
  return status;
}

/** The listing and the status a GET answer carries; a 500 for an unreadable trust store still carries the listing. */
export function projectTrustListingFrom(
  ok: boolean,
  status: number,
  data: Partial<ProjectTrustResponse & McpErrorResponse>,
): ProjectTrustMcpListing {
  const listing: ProjectMcpListing | undefined = Array.isArray(data.mcpServers)
    ? {
        mcpServers: data.mcpServers,
        ...(data.mcpFile ? { mcpFile: data.mcpFile } : {}),
        ...(data.mcpError !== undefined ? { mcpError: data.mcpError } : {}),
      }
    : undefined;
  if (ok && !data.error && listing && typeof data.requiresTrust === "boolean") {
    return { state: "loaded", listing, status: trustStatusFrom(data as ProjectTrustResponse) };
  }
  if (data.reason === "trust-unreadable" && listing) {
    return { state: "loaded", listing, statusError: data.error ?? `HTTP ${status}` };
  }
  return { state: "failed", error: data.error ?? `HTTP ${status}`, reason: data.reason };
}

/** Why the dialog no longer offers Trust: the folder's trust changed since the page read it. */
export function settledTrustNotice(status: ProjectTrustStatus | undefined): string | undefined {
  if (!status) return undefined;
  if (!status.requiresTrust) return "mcp.reason.trust-not-required";
  if (status.trusted) return "trust.alreadyTrusted";
  return undefined;
}
