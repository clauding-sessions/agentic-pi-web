import type { ProjectTrustStatus } from "@pi2web/shared/mcp-api-types";
import { useMcpChanges } from "@/hooks/mcp-settings/useMcpChanges";
import { useMcpCodemodeSave } from "@/hooks/mcp-settings/useMcpCodemodeSave";
import { useMcpOverview } from "@/hooks/mcp-settings/useMcpOverview";
import { useMcpServerTests } from "@/hooks/mcp-settings/useMcpServerTests";
import { useMcpSignIns } from "@/hooks/mcp-settings/useMcpSignIns";
import { McpConfigView } from "./mcp/McpConfigView";

/**
 * Settings › MCP: the servers of the global `mcp.json` and, with a project,
 * its `.pi/mcp.json`, from `GET /api/mcp`, which reads the files and nothing
 * else: no server is started or contacted to show this. Works without a
 * project; the Project group appears only with one. A server can be switched
 * on or off, a whole group at once, and removed with 60 seconds to undo,
 * through `POST /api/mcp`, whose answer is the overview after the change; open
 * sessions apply it at their next message. Test connects one server once
 * through `POST /api/mcp/test`, beside any change, and its result becomes the
 * row's state. An OAuth server signs in through `/api/mcp/sign-in`, whose
 * flow lives on the server and is polled here, and signs out through
 * `POST /api/mcp`. The Code mode choice, mode and budget are written through
 * `PUT /api/tools/settings`. An untrusted project's notice offers
 * Trust, which opens the page's trust dialog (AppShell owns trust), and the
 * panel reloads once the page's status for the folder changes. Add MCP server
 * opens the paste pane (`McpAddServer`); an Add that worked selects the new
 * server, tests it once, offers Sign in when it asks for one, and hands the
 * folder's new trust to the page when a project server was added.
 */
export function McpConfig({
  cwd,
  onClose,
  embedded = false,
  trust,
  onTrustProject,
  onProjectTrustChanged,
}: {
  cwd: string | null;
  onClose: () => void;
  embedded?: boolean;
  /** The page's trust status for `cwd`; a change reloads the panel. */
  trust?: ProjectTrustStatus | null;
  /** Opens the page's trust dialog for `cwd`; without it the trust notice has no button. */
  onTrustProject?: () => void;
  /** Hands the page `cwd`'s trust after an Add wrote to its `.pi/mcp.json` (and maybe trusted it). */
  onProjectTrustChanged?: (cwd: string, status: ProjectTrustStatus) => void;
}) {
  const { load, loadRef, setLoad, refreshing, selected, setSelected, refresh, applyOverview } = useMcpOverview(cwd, trust);
  const codemode = useMcpCodemodeSave(setLoad, refresh);
  const { tests, setTests, testServer } = useMcpServerTests(cwd, loadRef, refresh);
  const { signIns, setSignIns, startSignIn, pasteSignIn, cancelSignIn } = useMcpSignIns(cwd, loadRef, refresh);
  const changes = useMcpChanges({ cwd, loadRef, refresh, applyOverview, setTests, setSignIns, testServer, onProjectTrustChanged });

  return (
    <McpConfigView
      cwd={cwd}
      load={load}
      selected={selected}
      refreshing={refreshing}
      embedded={embedded}
      codemodeSave={codemode.codemodeSave}
      busy={changes.busy}
      actionError={changes.actionError}
      groupStatus={changes.groupStatus}
      undo={changes.undo}
      focusBack={changes.focusBack}
      tests={tests}
      signIns={signIns}
      adding={changes.adding}
      addDraft={changes.addDraft}
      addFailure={changes.addFailure}
      added={changes.added}
      onAddOpen={changes.openAdd}
      onAddDraftChange={changes.changeAddDraft}
      onAddSubmit={(request) => void changes.submitAdd(request)}
      onTest={(server) => void testServer(server)}
      onSignIn={(server) => void startSignIn(server)}
      onSignOut={(server) => void changes.signOut(server)}
      onSignInPaste={(server, flowId, value) => void pasteSignIn(server, flowId, value)}
      onSignInCancel={(server, flowId) => void cancelSignIn(server, flowId)}
      onSelect={(key) => {
        setSelected(key);
        changes.leaveForRow(key);
      }}
      onRefresh={() => void refresh()}
      onCodemodeChange={(preference) => void codemode.saveCodemode(preference)}
      onCodemodeModeChange={(mode) => void codemode.saveCodemodeMode(mode)}
      onCodemodeInlineBudgetSave={(budget) => void codemode.saveCodemodeInlineBudget(budget)}
      onServerSwitch={(server, enabled) => void changes.switchServer(server, enabled)}
      onServerSwitchInProject={(server, enabled) => void changes.switchServerInProject(server, enabled)}
      onExposureChange={(server, exposure) => void changes.setServerExposure(server, exposure)}
      onGroupSwitch={(scope, servers, enabled) => void changes.switchGroup(scope, servers, enabled)}
      onRemove={(server) => void changes.removeServer(server)}
      onUndo={() => void changes.undoRemoval()}
      onTrustProject={onTrustProject}
      onClose={onClose}
    />
  );
}
