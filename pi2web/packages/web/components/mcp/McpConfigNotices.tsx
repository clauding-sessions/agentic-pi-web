// Settings › MCP notices (components/mcp/McpConfigView.tsx): MCP unavailable, the host inactive, a project not listed,
// trust, the removal that can be undone and what the last Add wrote; and the footer's file problems or server count.

import type { Ref } from "react";
import type { McpConfigFileInfo, McpConfigFileProblem, McpServerInfo } from "@pi2web/shared/mcp-api-types";
import type { McpResponse } from "@pi2web/shared/mcp-api-responses";
import { useI18n } from "@/hooks/useI18n";
import { displayPathWithin } from "@/lib/files/display-path";
import { displayMcpPath, mcpFileProblemDetail, revealHiddenCharacters } from "@/lib/mcp-settings/mcp-server-display";
import { ConfigButton, ConfigFooterStatus, ConfigTrustNotice } from "@/components/settings-ui/ConfigControls";
import { ConfigNotice } from "@/components/SettingsUi";
import type { McpTestBlock, McpTestRun } from "@/lib/mcp-settings/test-runs";
import { MCP_READ_ONLY_KEYS, mcpWritesOff } from "@/lib/mcp-settings/switches";
import { isBlockingFileProblem, type McpNoticeText, type McpTrustNotice } from "@/lib/mcp-settings/groups";
import { mcpSignInActive, mcpSignInBlock, type McpSignInRun } from "@/lib/mcp-settings/sign-in";
import type { McpAddedNotice, McpConfigLoad, McpUndoNotice } from "@/lib/mcp-settings/view-state";
import { actionFailureText, failureText, noticeText } from "@/lib/mcp-settings/messages";

/** The notices above the list; up to six at once, scrolling in their own box so the list and the pane keep most of the height. */
export function McpConfigNotices({
  cwd,
  load,
  data,
  unavailable,
  unavailableNoticeId,
  trustNotice,
  trustNoticeId,
  trustMessage,
  onTrust,
  undo,
  undoButtonRef,
  onUndo,
  controlsBusy,
  added,
  addedServer,
  tests,
  signIns,
  busy,
  onSignIn,
}: {
  cwd: string | null;
  load: McpConfigLoad;
  /** The overview with the panel's own test results over each server's status. */
  data: McpResponse | undefined;
  unavailable: McpNoticeText | undefined;
  unavailableNoticeId: string;
  trustNotice: McpTrustNotice | undefined;
  trustNoticeId: string;
  /** The untrusted notice's text, with why the project's servers are read-only. */
  trustMessage: string;
  onTrust: (() => void) | undefined;
  undo: McpUndoNotice | null;
  undoButtonRef: Ref<HTMLButtonElement>;
  onUndo: () => void;
  controlsBusy: boolean;
  added: McpAddedNotice | null;
  addedServer: McpServerInfo | undefined;
  tests: Readonly<Record<string, McpTestRun>>;
  signIns: Readonly<Record<string, McpSignInRun>>;
  busy: string | null;
  onSignIn: (server: McpServerInfo) => void;
}) {
  const { t } = useI18n();
  const writesOff = data ? mcpWritesOff(data.mcp) : false;
  // MCP off says more: no session connects anything then.
  const hostInactive = unavailable ? undefined : data?.hostInactive;
  return (
    <div className="mcp-config-notices">
      {unavailable && (
        <ConfigNotice id={unavailableNoticeId}>
          {noticeText(unavailable, t)}
          {writesOff && <> {t(MCP_READ_ONLY_KEYS["mcp-off"])}</>}
          {data && !data.mcp.available && data.mcp.detail && (
            <> <code className="mcp-config-chip">{revealHiddenCharacters(data.mcp.detail)}</code></>
          )}
        </ConfigNotice>
      )}
      {hostInactive && (
        <ConfigNotice>{t("mcp.hostInactive", { path: displayMcpPath(hostInactive.cwd), owner: displayMcpPath(hostInactive.owner) })}</ConfigNotice>
      )}
      {load.state === "loaded" && load.projectError && (
        <ConfigNotice>{t("mcp.projectNotListed", { reason: failureText(load.projectError, t) })}</ConfigNotice>
      )}
      {trustNotice?.kind === "untrusted" && (
        <ConfigTrustNotice id={trustNoticeId} message={trustMessage} trustLabel={t("mcp.trust.trustButton")} onTrust={onTrust} />
      )}
      {trustNotice?.kind === "inherited" && <ConfigNotice>{noticeText(trustNotice, t)}</ConfigNotice>}
      {undo && (
        <ConfigNotice
          action={undo.error?.reason === "undo-unavailable" ? undefined : (
            <ConfigButton ref={undoButtonRef} size="small" onClick={onUndo} disabled={undo.undoing || controlsBusy}>
              {undo.undoing ? t("mcp.undoing") : t("mcp.undo")}
            </ConfigButton>
          )}
        >
          {t("mcp.removed", { name: revealHiddenCharacters(undo.name), path: displayMcpPath(undo.path) })}
          {undo.error && <> {t("mcp.undoFailed")} {actionFailureText(undo.error, t)}</>}
        </ConfigNotice>
      )}
      {added && data && addedServer && (
        <McpAddedNoticeView
          added={added}
          cwd={cwd}
          server={addedServer}
          testing={tests[added.key]?.running === true}
          signIn={signIns[added.key]}
          signingOut={busy === `sign-out:${added.key}`}
          signInBlock={addedServer ? mcpSignInBlock(addedServer, data) : undefined}
          onSignIn={onSignIn}
        />
      )}
    </div>
  );
}

/** The footer's status: the files' problems, worst first, or how many servers are on. */
export function McpFooterStatus({ problems, counts }: {
  problems: readonly { file: McpConfigFileInfo; problem: McpConfigFileProblem }[];
  counts: { enabled: number; total: number };
}) {
  const { t } = useI18n();
  return problems.length > 0 ? (
      <ConfigFooterStatus
        tone={problems.some(({ problem }) => isBlockingFileProblem(problem)) ? "error" : "warning"}
        summary={problems.length === 1 ? t("mcp.footer.fileProblem") : t("mcp.footer.fileProblems", { count: problems.length })}
        details={problems.map(({ file, problem }) => {
          const detail = mcpFileProblemDetail(problem, file.realPath);
          return (
            <>
              <code className="mcp-config-chip">{displayMcpPath(file.path)}</code>{" "}
              {t(`mcp.fileProblem.${problem.reason}`)}
              {detail && <> <code className="mcp-config-chip">{detail}</code></>}
            </>
          );
        })}
      />
    ) : (
      <ConfigFooterStatus summary={counts.total > 0 ? t("mcp.serverCount", { enabled: counts.enabled, total: counts.total }) : ""} />
    );
}

/**
 * What the last Add wrote, above the list: the server and its file, the folder
 * it trusted in the same step, the test that follows, and Sign in when that
 * test found the server asks for one. A project file is named from the
 * panel's folder (`./.pi/mcp.json`), which the subtitle shows, and that folder
 * as "this folder", as the Add button named it: two absolute paths took a
 * quarter of a phone screen. The detail pane's File row keeps the full path.
 */
function McpAddedNoticeView({
  added,
  cwd,
  server,
  testing,
  signIn,
  signingOut,
  signInBlock,
  onSignIn,
}: {
  added: McpAddedNotice;
  /** The panel's project folder, which project paths are shown from. */
  cwd: string | null;
  /** The server as listed now; the notice goes once the file no longer defines it. */
  server: McpServerInfo;
  testing: boolean;
  signIn: McpSignInRun | undefined;
  /** A Sign out of the same server is on its way; it would cancel a sign-in started now on arrival. */
  signingOut: boolean;
  signInBlock: McpTestBlock | undefined;
  onSignIn: (server: McpServerInfo) => void;
}) {
  const { t } = useI18n();
  const name = revealHiddenCharacters(added.name);
  const path = added.scope === "project" && cwd ? revealHiddenCharacters(displayPathWithin(added.path, cwd)) : displayMcpPath(added.path);
  const status = server.status;
  const asksSignIn = !testing && status?.origin === "test" && status.state === "needs-auth" && server.usesOAuth;
  const signingIn = signIn?.starting === true || mcpSignInActive(signIn);
  return (
    <ConfigNotice
      action={asksSignIn && !signingIn && !signingOut && !signInBlock ? (
        <ConfigButton size="small" variant="primary" onClick={() => onSignIn(server)}>
          {t("mcp.signIn.button")}
        </ConfigButton>
      ) : undefined}
    >
      {added.trustedFolder === undefined
        ? t("mcp.add.added", { name, path })
        : added.trustedFolder === cwd
          ? t("mcp.add.addedTrustedHere", { name, path })
          : t("mcp.add.addedTrusted", { name, path, folder: displayMcpPath(added.trustedFolder) })}
      {testing && <> {t("mcp.add.testing")}</>}
      {asksSignIn && <> {t("mcp.add.needsSignIn")}</>}
    </ConfigNotice>
  );
}
