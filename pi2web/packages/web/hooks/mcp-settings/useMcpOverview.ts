// Settings › MCP: the overview GET /api/mcp read, reloaded when the folder's trust changes, and the selected row,
// remembered per folder. A change's answer replaces the overview through applyOverview().

import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { McpResponse } from "@pi2web/shared/mcp-api-responses";
import type { ProjectTrustStatus } from "@pi2web/shared/mcp-api-types";
import { loadMcpOverview } from "@/lib/api/mcp";
import { mcpServerGroups, pickMcpSelection } from "@/lib/mcp-settings/groups";
import type { McpConfigLoad } from "@/lib/mcp-settings/view-state";
import { getLastSettingsSelection, setLastSettingsSelection } from "@/lib/settings/settings-navigation";
import { projectTrustReloadKey } from "@/lib/settings/settings-ui";

export interface McpOverview {
  load: McpConfigLoad;
  setLoad: Dispatch<SetStateAction<McpConfigLoad>>;
  /** The load as it stands now, for an answer to read after awaiting. */
  loadRef: RefObject<McpConfigLoad>;
  refreshing: boolean;
  selected: string | null;
  setSelected: Dispatch<SetStateAction<string | null>>;
  refresh: () => Promise<void>;
  applyOverview: (data: McpResponse, select?: string) => void;
}

export function useMcpOverview(cwd: string | null, trust: ProjectTrustStatus | null | undefined): McpOverview {
  const [load, setLoad] = useState<McpConfigLoad>({ state: "loading" });
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<string | null>(() => getLastSettingsSelection("mcp", cwd));
  // A later load (Refresh, or the panel's project changing) wins over an earlier one still on its way.
  const requestRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;

  const refresh = useCallback(async () => {
    const request = ++requestRef.current;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setRefreshing(true);
    const result = await loadMcpOverview(cwd, undefined, controller.signal);
    if (request !== requestRef.current) return;
    setRefreshing(false);
    if (!result.ok) {
      setLoad({ state: "failed", error: result.error });
      return;
    }
    setLoad({ state: "loaded", data: result.data, ...(result.projectError ? { projectError: result.projectError } : {}) });
    setSelected((current) => pickMcpSelection(mcpServerGroups(result.data, Boolean(cwd)), current));
  }, [cwd]);

  // A new trust decision for the folder (the trust dialog trusted it, or read
  // one made elsewhere) loads the panel again, in place, so the project's
  // servers and notices follow while the selection stays.
  const trustKey = projectTrustReloadKey(trust);
  useEffect(() => {
    void refresh();
    return () => {
      requestRef.current += 1;
      controllerRef.current?.abort();
    };
  }, [refresh, trustKey]);

  // A change answers with the overview read after it, which replaces the
  // listing; a load still on its way may predate the change, so it is dropped.
  const applyOverview = useCallback((data: McpResponse, select?: string) => {
    requestRef.current += 1;
    controllerRef.current?.abort();
    setRefreshing(false);
    setLoad((current) => ({
      state: "loaded",
      data,
      ...(current.state === "loaded" && current.projectError ? { projectError: current.projectError } : {}),
    }));
    setSelected((current) => pickMcpSelection(mcpServerGroups(data, Boolean(cwd)), select ?? current));
  }, [cwd]);

  useEffect(() => {
    if (selected) setLastSettingsSelection("mcp", selected, cwd);
  }, [cwd, selected]);


  return { load, setLoad, loadRef, refreshing, selected, setSelected, refresh, applyOverview };
}
