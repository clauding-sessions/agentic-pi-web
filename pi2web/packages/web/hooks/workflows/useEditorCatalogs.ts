// [agentic-fork] What the editor's nodes pick from: the agent profiles of the folder of the first
// agent node (Node Creator and agent cards) and the stored credentials.
import { useCallback, useEffect, useMemo, useState } from "react";
import { workflowApi, type AgentCatalogEntry, type CredentialListItem } from "@/lib/api/workflows";
import type { WorkflowNode } from "@/lib/workflows/types";

export function useEditorCatalogs(nodes: WorkflowNode[]) {
  const [profiles, setProfiles] = useState<AgentCatalogEntry[]>([]);
  const [credentials, setCredentials] = useState<CredentialListItem[]>([]);

  const agentCwd = useMemo(() => {
    const value = nodes.find((node) => node.type === "pi.agent")?.parameters.cwd;
    return typeof value === "string" && value && !value.startsWith("=") ? value : undefined;
  }, [nodes]);

  const loadProfiles = useCallback(() => {
    workflowApi.agents(agentCwd).then((body) => setProfiles(body.profiles)).catch(() => undefined);
  }, [agentCwd]);
  useEffect(loadProfiles, [loadProfiles]);
  const agentCatalog = useMemo(() => new Map(profiles.map((profile) => [profile.name, profile])), [profiles]);

  const loadCredentials = useCallback(() => {
    workflowApi.credentials().then((body) => setCredentials(body.items)).catch(() => undefined);
  }, []);
  useEffect(loadCredentials, [loadCredentials]);

  return { profiles, agentCatalog, loadProfiles, credentials, loadCredentials };
}
