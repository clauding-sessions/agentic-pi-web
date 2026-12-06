// Settings › MCP as shown (components/McpConfig.tsx loads and changes it): the notices, the server list with the
// Code mode row, the selected row's pane or the add pane, and the footer. Pure, so tests render it from fixtures.

import { useEffect, useId, useRef } from "react";
import type { McpExposure } from "@pi2web/shared/mcp-types";
import type { CodemodeMode, McpCodemodePreference, McpScope, McpServerInfo } from "@pi2web/shared/mcp-api-types";
import { useI18n } from "@/hooks/useI18n";
import { shortenPath } from "@/lib/files/display-path";
import { displayMcpPath } from "@/lib/mcp-settings/mcp-server-display";
import { focusAfterChange, focusIfLost } from "@/lib/layout/stacked-dialog";
import { ConfigButton } from "@/components/settings-ui/ConfigControls";
import { ConfigListAction } from "@/components/SettingsUi";
import { ConfigDetail, ConfigDetailStack, ConfigEmptyState, ConfigFooter, ConfigPanelShell, ConfigSidebar, ConfigSidebarList, ConfigSplitView } from "@/components/SettingsUi";
import { mcpTestBlock, type McpTestRun, mcpTestRunFor, mcpWithTestResults } from "@/lib/mcp-settings/test-runs";
import { MCP_READ_ONLY_KEYS, mcpInProjectView, mcpWriteBlock, type McpWriteBlock, mcpWritesOff } from "@/lib/mcp-settings/switches";
import { mcpEffectiveAutoEnableCodemode } from "@/lib/mcp-settings/codemode";
import {
  mcpEmptyDetailKey,
  mcpFileProblems,
  mcpGroupCounts,
  mcpProjectTrustable,
  mcpServerGroups,
  mcpTrustNotice,
  mcpUnavailableNotice,
} from "@/lib/mcp-settings/groups";
import { MCP_CODEMODE_SELECTION, mcpRowContext, mcpServerKey } from "@/lib/mcp-settings/rows";
import type { McpActionFailure } from "@/lib/api/mcp";
import { McpAddServer } from "./McpAddServer";
import type { McpAddActionRequest } from "@/lib/mcp-settings/add-target";
import { EMPTY_MCP_ADD_DRAFT, type McpAddDraft } from "@/lib/mcp-settings/add-draft";
import { mcpSignInBlock, type McpSignInRun, mcpSignOutBlock } from "@/lib/mcp-settings/sign-in";
import type {
  McpActionErrorState,
  McpAddedNotice,
  McpCodemodeSaveState,
  McpConfigLoad,
  McpFocusBack,
  McpGroupStatus,
  McpUndoNotice,
} from "@/lib/mcp-settings/view-state";
import { failureText, noticeText } from "@/lib/mcp-settings/messages";
import { McpCodemodeDetail } from "./McpCodemodeDetail";
import { McpConfigNotices, McpFooterStatus } from "./McpConfigNotices";
import { McpServerDetail } from "./McpServerDetail";
import { McpCodemodeRow, McpServerGroupList } from "./McpServerList";

/** The panel for a load in any state, without the fetch; exported for tests. */
export function McpConfigView({
  cwd,
  load,
  selected,
  refreshing,
  embedded,
  codemodeSave = { saving: false, error: null },
  busy = null,
  actionError = null,
  groupStatus = null,
  undo = null,
  focusBack = null,
  tests = {},
  signIns = {},
  adding = false,
  addDraft = EMPTY_MCP_ADD_DRAFT,
  addFailure = null,
  added = null,
  onAddOpen = () => {},
  onAddDraftChange = () => {},
  onAddSubmit = () => {},
  onSelect,
  onRefresh,
  onCodemodeChange,
  onCodemodeModeChange = () => {},
  onCodemodeInlineBudgetSave = () => {},
  onServerSwitch = () => {},
  onServerSwitchInProject = () => {},
  onExposureChange = () => {},
  onGroupSwitch = () => {},
  onRemove = () => {},
  onUndo = () => {},
  onTest = () => {},
  onSignIn = () => {},
  onSignOut = () => {},
  onSignInPaste = () => {},
  onSignInCancel = () => {},
  onTrustProject,
  onClose,
}: {
  cwd: string | null;
  load: McpConfigLoad;
  selected: string | null;
  refreshing: boolean;
  embedded: boolean;
  codemodeSave?: McpCodemodeSaveState;
  /** The change on its way, if any: `switch:<key>`, `in-project:<key>`, `remove:<key>`, `sign-out:<key>`, `group:<scope>` or `undo`. */
  busy?: string | null;
  actionError?: McpActionErrorState | null;
  groupStatus?: McpGroupStatus | null;
  undo?: McpUndoNotice | null;
  /** The control the last answered change was started from, to give focus back to. */
  focusBack?: McpFocusBack | null;
  /** The panel's tests by server key: running, their last answer, or why one failed. */
  tests?: Readonly<Record<string, McpTestRun>>;
  /** The panel's sign-ins by server key: starting, the flow as last polled, or why a request failed. */
  signIns?: Readonly<Record<string, McpSignInRun>>;
  /** The add pane is shown instead of the selected row's detail. */
  adding?: boolean;
  addDraft?: McpAddDraft;
  /** Why the route refused the last Add. */
  addFailure?: McpActionFailure | null;
  /** What the last Add wrote, for its notice. */
  added?: McpAddedNotice | null;
  onAddOpen?: () => void;
  onAddDraftChange?: (draft: McpAddDraft) => void;
  onAddSubmit?: (request: McpAddActionRequest) => void;
  onSelect: (key: string) => void;
  onRefresh: () => void;
  onCodemodeChange: (preference: McpCodemodePreference) => void;
  /** Saves the global `codemode.mode`; "on" removes it, pi's default. */
  onCodemodeModeChange?: (mode: CodemodeMode) => void;
  /** Saves the global `codemode.inlineBudget`; null removes it, for pi's default. */
  onCodemodeInlineBudgetSave?: (budget: number | null) => void;
  onServerSwitch?: (server: McpServerInfo, enabled: boolean) => void;
  /** Turns a global server on or off in the listed project alone. */
  onServerSwitchInProject?: (server: McpServerInfo, enabled: boolean) => void;
  onExposureChange?: (server: McpServerInfo, exposure: McpExposure) => void;
  onGroupSwitch?: (scope: McpScope, servers: McpServerInfo[], enabled: boolean) => void;
  onRemove?: (server: McpServerInfo) => void;
  onUndo?: () => void;
  onTest?: (server: McpServerInfo) => void;
  onSignIn?: (server: McpServerInfo) => void;
  onSignOut?: (server: McpServerInfo) => void;
  onSignInPaste?: (server: McpServerInfo, flowId: string, value: string) => void;
  onSignInCancel?: (server: McpServerInfo, flowId: string) => void;
  onTrustProject?: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const unavailableNoticeId = useId();
  const trustNoticeId = useId();
  // The panel's own test results count as each server's status while they are the newest.
  const data = load.state === "loaded" ? mcpWithTestResults(load.data, tests) : undefined;
  const groups = data ? mcpServerGroups(data, Boolean(cwd)) : [];
  const context = data ? mcpRowContext(data) : undefined;
  const servers = groups.flatMap((group) => group.servers);
  const selectedServer = servers.find((server) => mcpServerKey(server) === selected);
  const addedServer = added ? servers.find((server) => mcpServerKey(server) === added.key) : undefined;
  const unavailable = data ? mcpUnavailableNotice(data.mcp) : undefined;
  const projectFile = data?.files.find((file) => file.scope === "project");
  const trustNotice = data ? mcpTrustNotice(data.project, projectFile) : undefined;
  // Trust only where the dialog would offer it: the folder requires trust and is not trusted.
  const onTrust = onTrustProject && mcpProjectTrustable(data?.project) ? onTrustProject : undefined;
  const offersTrust = trustNotice?.kind === "untrusted" && onTrust !== undefined;
  // The trust dialog hands focus back to Trust… when it closes, and after a
  // successful trust the reload removes that button with its notice: focus
  // would fall to the page behind Settings. It goes to the selected row
  // instead, which the reload keeps; focus anywhere else stays where it is.
  // No row is selected while the add pane is open or the list is empty, so
  // every fallback ends at the Add MCP server action, on screen whenever the
  // overview has loaded.
  const selectedRowRef = useRef<HTMLButtonElement>(null);
  const addActionRef = useRef<HTMLButtonElement>(null);
  const focusFallback = () => selectedRowRef.current ?? addActionRef.current;
  const offeredTrustRef = useRef(offersTrust);
  useEffect(() => {
    const offeredTrust = offeredTrustRef.current;
    offeredTrustRef.current = offersTrust;
    if (offeredTrust && !offersTrust) focusIfLost(document, focusFallback());
  }, [offersTrust]);
  // A removal unmounts the pane its Remove button sat in, and a finished or
  // expired undo the notice its Undo button sat in, so focus would fall to the
  // page behind Settings: it moves to Undo once offered, and to the selected
  // row once the notice goes. Focus anywhere else stays where it is.
  const undoButtonRef = useRef<HTMLButtonElement>(null);
  const undoToken = undo?.token;
  const shownUndoRef = useRef(undoToken);
  useEffect(() => {
    const shown = shownUndoRef.current;
    shownUndoRef.current = undoToken;
    if (undoToken !== undefined && undoToken !== shown) focusIfLost(document, undoButtonRef.current);
    else if (shown !== undefined && undoToken === undefined) focusIfLost(document, focusFallback());
  }, [undoToken]);
  const problems = data ? mcpFileProblems(data.files) : [];
  const counts = mcpGroupCounts(servers);
  const globalFile = data?.files.find((file) => file.scope === "global");
  const autoEnable = data ? mcpEffectiveAutoEnableCodemode(data) : undefined;
  const emptyKey = data ? mcpEmptyDetailKey(servers.length, data.files) : undefined;
  // Every control waits while a change, a Code mode save or a load is on its way, so the listing a click
  // acts on is the one shown, and one write's answer never replaces what another just saved.
  const controlsBusy = busy !== null || refreshing || codemodeSave.saving;
  // Waiting disables the control a change was started from, and a disabled
  // element loses focus to the page behind Settings. Once nothing waits (a
  // refused change waits for its reload too), focus goes back to it, or to the
  // selected row when it went away or stays disabled; only when it fell to the
  // page. Declared after the Undo effects: a removal that worked gives Undo
  // focus, and a later fallback must not take it.
  const handledFocusBackRef = useRef<McpFocusBack | null>(null);
  useEffect(() => {
    if (!focusBack || controlsBusy || handledFocusBackRef.current === focusBack) return;
    handledFocusBackRef.current = focusBack;
    if (focusBack.toSelectedRow) focusIfLost(document, focusFallback());
    else focusAfterChange(document, focusBack.control, focusFallback());
  }, [focusBack, controlsBusy]);
  const writeBlock = (scope: McpScope): McpWriteBlock | undefined => (data ? mcpWriteBlock(scope, data) : undefined);
  const writesOff = data ? mcpWritesOff(data.mcp) : false;
  const projectServers = groups.find((group) => group.scope === "project")?.servers ?? [];
  const projectBlock = writeBlock("project");
  // The notices above the list say why a switch cannot be used; a disabled one points at them.
  const blockNoticeId = (block: McpWriteBlock | undefined) => {
    if (block === "mcp-off") return unavailable ? unavailableNoticeId : undefined;
    return block && trustNotice?.kind === "untrusted" ? trustNoticeId : undefined;
  };
  const trustMessage = trustNotice?.kind === "untrusted"
    ? [
        noticeText(trustNotice, t),
        projectBlock && projectBlock !== "mcp-off" && projectServers.length > 0 ? t(MCP_READ_ONLY_KEYS[projectBlock]) : null,
      ].filter(Boolean).join(" ")
    : "";

  return (
    <ConfigPanelShell
      embedded={embedded}
      title={t("settings.mcp")}
      subtitle={cwd ? shortenPath(cwd) : undefined}
      closeLabel={t("i18n.close")}
      onClose={onClose}
    >
      <McpConfigNotices
        cwd={cwd}
        load={load}
        data={data}
        unavailable={unavailable}
        unavailableNoticeId={unavailableNoticeId}
        trustNotice={trustNotice}
        trustNoticeId={trustNoticeId}
        trustMessage={trustMessage}
        onTrust={onTrust}
        undo={undo}
        undoButtonRef={undoButtonRef}
        onUndo={onUndo}
        controlsBusy={controlsBusy}
        added={added}
        addedServer={addedServer}
        tests={tests}
        signIns={signIns}
        busy={busy}
        onSignIn={onSignIn}
      />

      <ConfigSplitView>
        <ConfigSidebar>
          <ConfigSidebarList>
            {load.state === "loading" ? (
              <div className="config-sidebar-message">{t("i18n.loading")}</div>
            ) : load.state === "failed" ? (
              <div role="alert" className="config-sidebar-message is-error">
                {t("mcp.loadFailed")} {failureText(load.error, t)}
              </div>
            ) : data && context ? (
              <>
                {/* First, so the 190px phone sidebar always shows it, however many servers follow. */}
                <div className="config-sidebar-group">
                  <McpCodemodeRow
                    codemode={data.codemode}
                    active={!adding && selected === MCP_CODEMODE_SELECTION}
                    rowRef={selectedRowRef}
                    onSelect={onSelect}
                  />
                </div>
                {groups.map((group) => {
                  const block = writeBlock(group.scope);
                  return (
                    <McpServerGroupList
                      key={group.scope}
                      group={group}
                      context={context}
                      selected={adding ? null : selected}
                      selectedRowRef={selectedRowRef}
                      block={block}
                      blockNoticeId={blockNoticeId(block)}
                      busy={busy}
                      controlsBusy={controlsBusy}
                      status={groupStatus?.scope === group.scope ? groupStatus : null}
                      onSelect={onSelect}
                      onGroupSwitch={onGroupSwitch}
                    />
                  );
                })}
              </>
            ) : null}
          </ConfigSidebarList>
          {data && (
            <ConfigListAction ref={addActionRef} active={adding} onClick={onAddOpen}>
              {t("mcp.add.action")}
            </ConfigListAction>
          )}
        </ConfigSidebar>

        <ConfigDetail>
          <ConfigDetailStack className="is-fill">
            {!data || !context || !autoEnable || !emptyKey ? null : adding ? (
              <McpAddServer
                data={data}
                cwd={cwd}
                draft={addDraft}
                busy={busy === "add"}
                controlsBusy={controlsBusy}
                failure={addFailure}
                onDraftChange={onAddDraftChange}
                onSubmit={onAddSubmit}
                onTrustProject={onTrust}
              />
            ) : selected === MCP_CODEMODE_SELECTION ? (
              <McpCodemodeDetail
                codemode={data.codemode}
                autoEnable={autoEnable}
                save={codemodeSave}
                serverBusy={busy !== null}
                onChange={onCodemodeChange}
                onModeChange={onCodemodeModeChange}
                onInlineBudgetSave={onCodemodeInlineBudgetSave}
              />
            ) : selectedServer ? (
              <McpServerDetail
                key={mcpServerKey(selectedServer)}
                server={selectedServer}
                context={context}
                codemode={data.codemode}
                toolSearchDisabled={data.toolSearchDisabled}
                autoEnable={autoEnable}
                block={writeBlock(selectedServer.scope)}
                blockNoticeId={blockNoticeId(writeBlock(selectedServer.scope))}
                uncheckedSaid={unavailable?.key === "mcp.unavailable.internals-unavailable"}
                inProject={mcpInProjectView(selectedServer, data)}
                inProjectBlock={writeBlock("project")}
                savedWhileOff={!data.mcp.available && !writesOff}
                busy={busy}
                controlsBusy={controlsBusy}
                actionError={actionError?.key === mcpServerKey(selectedServer) ? actionError.failure : null}
                test={mcpTestRunFor(tests[mcpServerKey(selectedServer)], selectedServer)}
                testBlock={mcpTestBlock(selectedServer, data)}
                signIn={signIns[mcpServerKey(selectedServer)]}
                signInBlock={mcpSignInBlock(selectedServer, data)}
                signOutBlock={mcpSignOutBlock(selectedServer, data)}
                onSwitch={onServerSwitch}
                onSwitchInProject={onServerSwitchInProject}
                onShowServer={(key) => {
                  onSelect(key);
                  // The pane the button sat in goes with the selection: focus follows to the row now selected.
                  requestAnimationFrame(() => focusIfLost(document, focusFallback()));
                }}
                onExposureChange={onExposureChange}
                onRemove={onRemove}
                onTest={onTest}
                onSignIn={onSignIn}
                onSignOut={onSignOut}
                onSignInPaste={onSignInPaste}
                onSignInCancel={onSignInCancel}
              />
            ) : (
              <ConfigEmptyState>
                {emptyKey === "mcp.empty"
                  ? t(emptyKey, { globalPath: displayMcpPath(globalFile?.path ?? "~/.pi/agent/mcp.json") })
                  : t(emptyKey)}
              </ConfigEmptyState>
            )}
          </ConfigDetailStack>
        </ConfigDetail>
      </ConfigSplitView>

      <ConfigFooter
        status={<McpFooterStatus problems={problems} counts={counts} />}
      >
        {!embedded && <ConfigButton onClick={onClose}>{t("i18n.close")}</ConfigButton>}
        <ConfigButton variant="secondary" onClick={onRefresh} disabled={controlsBusy}>
          {t("i18n.refresh")}
        </ConfigButton>
      </ConfigFooter>
    </ConfigPanelShell>
  );
}
