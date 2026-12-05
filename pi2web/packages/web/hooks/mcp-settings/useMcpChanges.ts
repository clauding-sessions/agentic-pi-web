// Settings › MCP changes through POST /api/mcp, one at a time: switches, exposure, remove and undo, sign out, a whole
// group, and Add with its pane. The answer is the overview after the change; a refused change reloads the listing.

import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { McpExposure } from "@pi2web/shared/mcp-types";
import type { McpActionResponse, McpResponse } from "@pi2web/shared/mcp-api-responses";
import type { McpScope, McpServerInfo, ProjectTrustStatus } from "@pi2web/shared/mcp-api-types";
import { type McpActionFailure, type McpActionRequest, type McpActionResult, postMcpAction } from "@/lib/api/mcp";
import { EMPTY_MCP_ADD_DRAFT, type McpAddDraft } from "@/lib/mcp-settings/add-draft";
import type { McpAddActionRequest } from "@/lib/mcp-settings/add-target";
import { mcpServerKey } from "@/lib/mcp-settings/rows";
import type { McpSignInRun } from "@/lib/mcp-settings/sign-in";
import { mcpGroupSwitchTargets } from "@/lib/mcp-settings/switches";
import { mcpTestBlock, type McpTestRun, mcpTestRunAfterSignOut } from "@/lib/mcp-settings/test-runs";
import type {
  McpActionErrorState,
  McpAddedNotice,
  McpConfigLoad,
  McpFocusBack,
  McpGroupStatus,
  McpUndoNotice,
} from "@/lib/mcp-settings/view-state";

/** The button a change is started from, when it has focus: a keyboard press, or a click in most browsers. */
function pressedButton(): HTMLButtonElement | HTMLSelectElement | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  return active instanceof HTMLButtonElement || active instanceof HTMLSelectElement ? active : null;
}

export interface McpChangesInput {
  cwd: string | null;
  loadRef: RefObject<McpConfigLoad>;
  refresh: () => Promise<void>;
  applyOverview: (data: McpResponse, select?: string) => void;
  setTests: Dispatch<SetStateAction<Record<string, McpTestRun>>>;
  setSignIns: Dispatch<SetStateAction<Record<string, McpSignInRun>>>;
  testServer: (server: McpServerInfo) => Promise<void>;
  onProjectTrustChanged?: (cwd: string, status: ProjectTrustStatus) => void;
}

export function useMcpChanges({
  cwd,
  loadRef,
  refresh,
  applyOverview,
  setTests,
  setSignIns,
  testServer,
  onProjectTrustChanged,
}: McpChangesInput) {
  // Which change is on its way (`switch:<key>`, `remove:<key>`, `sign-out:<key>`, `group:<scope>`, `undo`); one at a time.
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<McpActionErrorState | null>(null);
  const [groupStatus, setGroupStatus] = useState<McpGroupStatus | null>(null);
  const [undo, setUndo] = useState<McpUndoNotice | null>(null);
  const [focusBack, setFocusBack] = useState<McpFocusBack | null>(null);
  const actionControllerRef = useRef<AbortController | null>(null);
  // The add pane: open or not, what was typed (kept while another row is shown), why the last Add was refused, and what it added.
  const [adding, setAdding] = useState(false);
  const [addDraft, setAddDraft] = useState<McpAddDraft>(EMPTY_MCP_ADD_DRAFT);
  // The draft as it stands now, for an Add's answer to tell whether it is still about it: the pane
  // stays editable while the request is out, and every change makes a new draft object.
  const addDraftRef = useRef(addDraft);
  addDraftRef.current = addDraft;
  const [addFailure, setAddFailure] = useState<McpActionFailure | null>(null);
  const [added, setAdded] = useState<McpAddedNotice | null>(null);

  useEffect(() => () => {
    actionControllerRef.current?.abort();
    actionControllerRef.current = null;
  }, []);

  // Every control waits while a change runs, so only one is ever on its way.
  // A refused change reloads the listing: the file may no longer say what the
  // panel showed (a server removed meanwhile, a file that no longer parses),
  // and a change that timed out may still have landed.
  const runAction = useCallback(async (
    request: McpActionRequest,
    busyKey: string,
    select?: (data: McpActionResponse) => string | undefined,
  ): Promise<McpActionResult | undefined> => {
    actionControllerRef.current?.abort();
    const controller = new AbortController();
    actionControllerRef.current = controller;
    setBusy(busyKey);
    const current = loadRef.current;
    // The project only when the listing covers it: a folder the route refused would refuse the change too.
    const writeCwd = current.state === "loaded" && current.data.project ? cwd : null;
    const result = await postMcpAction(request, writeCwd, undefined, controller.signal);
    // Closed meanwhile: nothing is left to update.
    if (actionControllerRef.current !== controller) return undefined;
    actionControllerRef.current = null;
    setBusy(null);
    if (result.ok) applyOverview(result.data, select?.(result.data));
    else void refresh();
    return result;
  }, [applyOverview, cwd, loadRef, refresh]);

  const switchServer = useCallback(async (server: McpServerInfo, enabled: boolean) => {
    const key = mcpServerKey(server);
    const pressed = pressedButton();
    setActionError(null);
    setGroupStatus(null);
    const result = await runAction({ action: enabled ? "enable" : "disable", scope: server.scope, name: server.name }, `switch:${key}`);
    if (!result) return;
    if (!result.ok) setActionError({ key, failure: result.error });
    setFocusBack({ control: pressed });
  }, [runAction]);

  // A global server on or off in this project alone: an override in its .pi/mcp.json, like a switch.
  const switchServerInProject = useCallback(async (server: McpServerInfo, enabled: boolean) => {
    const key = mcpServerKey(server);
    const pressed = pressedButton();
    setActionError(null);
    setGroupStatus(null);
    const result = await runAction({ action: "set-in-project", name: server.name, enabled }, `in-project:${key}`);
    if (!result) return;
    if (!result.ok) setActionError({ key, failure: result.error });
    setFocusBack({ control: pressed });
  }, [runAction]);

  // Like a switch: the dropdown is disabled while the change runs, and gets focus back after.
  const setServerExposure = useCallback(async (server: McpServerInfo, exposure: McpExposure) => {
    const key = mcpServerKey(server);
    const pressed = pressedButton();
    setActionError(null);
    setGroupStatus(null);
    const result = await runAction({ action: "set-exposure", scope: server.scope, name: server.name, exposure }, `exposure:${key}`);
    if (!result) return;
    if (!result.ok) setActionError({ key, failure: result.error });
    setFocusBack({ control: pressed });
  }, [runAction]);

  // A removal that worked moves focus to Undo, and an undo that worked to the
  // row it put back (both in the view); only a failed one gives focus back to
  // the button pressed.
  const removeServer = useCallback(async (server: McpServerInfo) => {
    const key = mcpServerKey(server);
    const pressed = pressedButton();
    setActionError(null);
    setGroupStatus(null);
    const result = await runAction({ action: "remove", scope: server.scope, name: server.name }, `remove:${key}`);
    if (!result) return;
    if (!result.ok) {
      setActionError({ key, failure: result.error });
      setFocusBack({ control: pressed });
      return;
    }
    const removed = result.data.undo;
    if (removed) setUndo({ ...removed, undoing: false });
  }, [runAction]);

  const undoRemoval = useCallback(async () => {
    const notice = undo;
    if (!notice) return;
    const pressed = pressedButton();
    setActionError(null);
    setGroupStatus(null);
    setUndo({ ...notice, undoing: true, error: undefined });
    const result = await runAction(
      { action: "undo", token: notice.token },
      "undo",
      (data) => (data.restored ? mcpServerKey(data.restored) : undefined),
    );
    if (!result) return;
    setUndo((current) => {
      if (current?.token !== notice.token) return current;
      return result.ok ? null : { ...current, undoing: false, error: result.error };
    });
    if (!result.ok) setFocusBack({ control: pressed });
  }, [runAction, undo]);

  // Sign out deletes the URL's tokens from mcp-auth.json through POST /api/mcp,
  // which answers with the overview, like any change.
  const signOut = useCallback(async (server: McpServerInfo) => {
    const key = mcpServerKey(server);
    const pressed = pressedButton();
    setActionError(null);
    setGroupStatus(null);
    setSignIns((runs) => ({ ...runs, [key]: { ...runs[key], signOutError: undefined, signedOut: undefined } }));
    const result = await runAction({ action: "sign-out", scope: server.scope, name: server.name }, `sign-out:${key}`);
    if (!result) return;
    setSignIns((runs) => ({
      ...runs,
      [key]: result.ok ? { signedOut: { removed: result.data.signedOut?.removed === true } } : { ...runs[key], signOutError: result.error },
    }));
    // The route forgot what connections found; this panel's own test answers go too, or one would
    // read Connected over the untested entry until Settings closed.
    if (result.ok) {
      const now = Date.now();
      setTests((runs) => {
        const next = mcpTestRunAfterSignOut(runs[key], now);
        return next ? { ...runs, [key]: next } : runs;
      });
    }
    setFocusBack({ control: pressed });
  }, [runAction, setSignIns, setTests]);

  // Add writes through POST /api/mcp like any change, after the explicit click
  // that followed the preview; the server is then tested once, as the ADR has
  // it, and only then: an install link hides its command until the preview.
  const submitAdd = useCallback(async (request: McpAddActionRequest) => {
    const pressed = pressedButton();
    const sent = addDraftRef.current;
    setActionError(null);
    setGroupStatus(null);
    setAddFailure(null);
    const result = await runAction(request, "add", (data) => (data.added ? mcpServerKey(data.added) : undefined));
    if (!result) return;
    // Edited while the request was out: the answer is about the draft as it was sent.
    const edited = addDraftRef.current !== sent;
    if (!result.ok) {
      // A refusal of the old draft says nothing of the new one, and acting on it (the host-variable
      // confirmation, Use <name>) would send the new draft with the old answer's names.
      if (!edited) setAddFailure(result.error);
      // A folder that changed under the step: the page shows its trust as it is now.
      if (result.error.trust && cwd) onProjectTrustChanged?.(cwd, result.error.trust);
      setFocusBack({ control: pressed });
      return;
    }
    const { added: written, trust: writtenTrust, trustedFolder } = result.data;
    setAdding(false);
    // What was typed since is kept for the next Add rather than thrown away.
    if (!edited) setAddDraft(EMPTY_MCP_ADD_DRAFT);
    // The pane goes with its button and its box: focus moves to the new server's row, which the answer selected.
    setFocusBack({ control: null, toSelectedRow: true });
    if (!written) return;
    setAdded({ ...written, key: mcpServerKey(written), ...(trustedFolder && cwd ? { trustedFolder: cwd } : {}) });
    if (writtenTrust && cwd) onProjectTrustChanged?.(cwd, writtenTrust);
    const listed = result.data.servers.find((item) => mcpServerKey(item) === mcpServerKey(written));
    if (listed && !mcpTestBlock(listed, result.data)) void testServer(listed);
  }, [cwd, onProjectTrustChanged, runAction, testServer]);

  // The notice goes when the route lets the removal go.
  const undoToken = undo?.token;
  const undoExpiresInMs = undo?.expiresInMs;
  useEffect(() => {
    if (undoToken === undefined || undoExpiresInMs === undefined) return;
    const timer = setTimeout(() => setUndo((current) => (current?.token === undoToken ? null : current)), undoExpiresInMs);
    return () => clearTimeout(timer);
  }, [undoToken, undoExpiresInMs]);

  // One request for the whole group, answered per server: the ones the route
  // refuses keep their state and are named under the heading, and so are the
  // ones referencing P2W_PASSWORD, which switching on leaves off.
  const switchGroup = useCallback(async (scope: McpScope, servers: McpServerInfo[], enabled: boolean) => {
    const { targets, keptOff } = mcpGroupSwitchTargets(servers, enabled);
    const pressed = pressedButton();
    setActionError(null);
    setGroupStatus(keptOff > 0 ? { scope, keptOff, failures: [], total: 0 } : null);
    if (targets.length === 0) return;
    const result = await runAction(
      { action: "set-enabled", enabled, servers: targets.map(({ scope: serverScope, name }) => ({ scope: serverScope, name })) },
      `group:${scope}`,
    );
    if (!result) return;
    setFocusBack({ control: pressed });
    if (!result.ok) {
      setGroupStatus({ scope, keptOff, failures: [], total: targets.length, error: result.error });
      return;
    }
    const results = result.data.results ?? [];
    const failures = results
      .filter((item) => item.reason !== undefined)
      .map((item) => ({ name: item.name, failure: { error: item.error ?? "", reason: item.reason } }));
    setGroupStatus(failures.length > 0 || keptOff > 0 ? { scope, keptOff, failures, total: results.length } : null);
  }, [runAction]);

  const openAdd = useCallback(() => {
    setAdding(true);
    setAdded(null);
    setActionError(null);
  }, []);

  const changeAddDraft = useCallback((draft: McpAddDraft) => {
    addDraftRef.current = draft;
    setAddDraft(draft);
    // What was refused was about the draft as it stood.
    setAddFailure(null);
  }, []);

  /** Another row was selected: its pane replaces the add pane and the last change's error. */
  const leaveForRow = useCallback((key: string) => {
    setActionError(null);
    setAdding(false);
    setAdded((current) => (current?.key === key ? current : null));
  }, []);

  return {
    busy,
    actionError,
    groupStatus,
    undo,
    focusBack,
    adding,
    addDraft,
    addFailure,
    added,
    openAdd,
    changeAddDraft,
    leaveForRow,
    switchServer,
    switchServerInProject,
    setServerExposure,
    removeServer,
    undoRemoval,
    signOut,
    submitAdd,
    switchGroup,
  };
}
