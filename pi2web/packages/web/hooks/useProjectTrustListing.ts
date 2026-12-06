// The trust dialog's listing, read when it opens (not the status the page loaded with: the file can change in
// between). A listing that fails or takes MCP_LISTING_TIMEOUT_MS stops holding Trust back; a loaded one hands the
// folder's current trust to `onStatus`.

import { useEffect, useRef, useState } from "react";
import type { ProjectTrustStatus } from "@pi2web/shared/mcp-api-types";
import { readProjectTrustListing } from "@/lib/api/project-trust";
import { errorMessage } from "@/lib/errors";
import { MCP_LISTING_TIMEOUT_MS, projectTrustListingFrom, type ProjectTrustMcpListing } from "@/lib/sessions/project-trust-listing";

export function useProjectTrustListing(cwd: string, onStatus: ((status: ProjectTrustStatus) => void) | undefined): ProjectTrustMcpListing {
  const [listing, setListing] = useState<ProjectTrustMcpListing>({ state: "loading" });
  // Read through a ref, so a new callback on every page render does not fetch again.
  const onStatusRef = useRef(onStatus);
  useEffect(() => {
    onStatusRef.current = onStatus;
  }, [onStatus]);

  useEffect(() => {
    let active = true;
    let timedOut = false;
    setListing({ state: "loading" });
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, MCP_LISTING_TIMEOUT_MS);
    readProjectTrustListing(cwd, controller.signal)
      .then(({ ok, status, data }) => {
        if (!active) return;
        const next = projectTrustListingFrom(ok, status, data);
        setListing(next);
        if (next.state === "loaded" && next.status) onStatusRef.current?.(next.status);
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setListing(timedOut ? { state: "failed", timedOut: true } : { state: "failed", error: errorMessage(reason) });
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [cwd]);

  return listing;
}
