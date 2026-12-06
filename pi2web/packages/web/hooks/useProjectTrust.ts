// The project's trust as the page shows it (the restricted-mode banner, Settings), read whenever the project changes,
// and the trust dialog: open, busy, its error, and Trust, after which `onTrusted` reloads what trust unlocks.

import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectTrustStatus } from "@pi2web/shared/mcp-api-types";
import { readProjectTrust, trustProject } from "@/lib/api/project-trust";
import { errorMessage } from "@/lib/errors";
import type { ProjectTrustFailure } from "@/lib/sessions/project-trust-listing";

export function useProjectTrust(projectTrustCwd: string | null, onTrusted: () => void) {
  const [projectTrust, setProjectTrust] = useState<ProjectTrustStatus | null>(null);
  const [projectTrustDialogOpen, setProjectTrustDialogOpen] = useState(false);
  const [projectTrustBusy, setProjectTrustBusy] = useState(false);
  const [projectTrustError, setProjectTrustError] = useState<ProjectTrustFailure | null>(null);
  const onTrustedRef = useRef(onTrusted);
  onTrustedRef.current = onTrusted;

  useEffect(() => {
    setProjectTrust(null);
    setProjectTrustDialogOpen(false);
    setProjectTrustError(null);
    if (!projectTrustCwd) return;

    const controller = new AbortController();
    // The answer also lists the project's MCP servers (`mcpFile`, `mcpServers`), unused here: the
    // trust dialog fetches the listing again when it opens, since the file can change in between.
    readProjectTrust(projectTrustCwd, controller.signal)
      .then(setProjectTrust)
      .catch((error) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        console.error("Failed to load project trust:", error);
      });
    return () => controller.abort();
  }, [projectTrustCwd]);

  const handleTrustProject = useCallback(async () => {
    if (!projectTrustCwd || projectTrustBusy) return;
    setProjectTrustBusy(true);
    setProjectTrustError(null);
    try {
      const result = await trustProject(projectTrustCwd);
      if (!result.ok) {
        // The dialog translates the reason; the English error is only its diagnostic.
        setProjectTrustError(result.error);
        return;
      }
      setProjectTrust(result.status);
      setProjectTrustDialogOpen(false);
      onTrustedRef.current();
    } catch (error) {
      setProjectTrustError({ error: errorMessage(error) });
    } finally {
      setProjectTrustBusy(false);
    }
  }, [projectTrustBusy, projectTrustCwd]);

  // The restricted-mode banner and Settings › MCP's trust notice open the same dialog.
  const openProjectTrustDialog = useCallback(() => {
    setProjectTrustError(null);
    setProjectTrustDialogOpen(true);
  }, []);

  /** Cancel, unless Trust is on its way. */
  const closeProjectTrustDialog = useCallback(() => {
    if (!projectTrustBusy) setProjectTrustDialogOpen(false);
  }, [projectTrustBusy]);

  // Settings › MCP added a project server: `.pi/mcp.json` alone makes a folder require trust, and a
  // fresh folder was trusted in the same step. Every mounted section reloads in place on the new
  // status (projectTrustReloadKey); nothing was rebuilt, so the chat needs no new session key.
  const handleProjectTrustChanged = useCallback((cwd: string, status: ProjectTrustStatus) => {
    if (cwd === projectTrustCwd) setProjectTrust(status);
  }, [projectTrustCwd]);

  return {
    projectTrust,
    setProjectTrust,
    projectTrustDialogOpen,
    projectTrustBusy,
    projectTrustError,
    handleTrustProject,
    openProjectTrustDialog,
    closeProjectTrustDialog,
    handleProjectTrustChanged,
  };
}
