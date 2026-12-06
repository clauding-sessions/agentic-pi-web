// Settings › MCP pane of one server: what its file says, its switches and exposure, Test, sign-in and Remove.

import { useId } from "react";
import type { McpExposure } from "@pi2web/shared/mcp-types";
import type { McpCodemodeInfo, McpResponse } from "@pi2web/shared/mcp-api-responses";
import type { McpServerInfo } from "@pi2web/shared/mcp-api-types";
import { useI18n } from "@/hooks/useI18n";
import {
  displayMcpPath,
  mcpFieldLabel,
  mcpOverrideNotice,
  mcpServerHasHiddenCharacters,
  mcpServerTarget,
  mcpVariableChips,
  mcpVariableReferencesKey,
  revealHiddenCharacters,
} from "@/lib/mcp-settings/mcp-server-display";
import { ConfigButton, ConfigSwitch } from "@/components/settings-ui/ConfigControls";
import { ConfigDetailActions, ConfigDetailGrid, ConfigDetailGridRow, ConfigDetailHeader, ConfigDetailHeaderInfo, ConfigDetailStack, ConfigDetailTitle } from "@/components/SettingsUi";
import { ConfigScopeTag } from "@/components/settings-ui/ConfigScope";
import type { McpTestBlock, McpTestRun } from "@/lib/mcp-settings/test-runs";
import type { McpInProjectView, McpWriteBlock } from "@/lib/mcp-settings/switches";
import { type McpAutoEnableCodemode, mcpExposureReachNotice } from "@/lib/mcp-settings/codemode";
import { MCP_EXPOSURE_KEYS, MCP_EXPOSURE_OPTIONS, MCP_EXPOSURE_SHORT_KEYS } from "@/lib/mcp-settings/groups";
import { type McpRowContext, mcpServerKey, mcpServerRowState } from "@/lib/mcp-settings/rows";
import type { McpActionFailure } from "@/lib/api/mcp";
import { McpSignInRow } from "./McpSignIn";
import type { McpSignInRun } from "@/lib/mcp-settings/sign-in";
import { scopeLabel } from "@/lib/settings/settings-ui";
import { actionFailureText, noticeText } from "@/lib/mcp-settings/messages";
import { McpFieldChips, McpStatusRow, McpTestButton, McpTestToolList } from "./McpServerStatus";

/** Env or header names: the values stay in the file and never reach the browser. */
function McpNameList({ names }: { names: readonly string[] }) {
  return (
    <span className="mcp-config-chips">
      {names.map((name) => <code key={name} className="mcp-config-chip">{revealHiddenCharacters(name)}</code>)}
    </span>
  );
}

export function McpServerDetail({
  server,
  context,
  codemode,
  toolSearchDisabled,
  autoEnable,
  block,
  blockNoticeId,
  uncheckedSaid,
  inProject,
  inProjectBlock,
  savedWhileOff,
  busy,
  controlsBusy,
  actionError,
  test,
  testBlock,
  signIn,
  signInBlock,
  signOutBlock,
  onSwitch,
  onSwitchInProject,
  onShowServer,
  onExposureChange,
  onRemove,
  onTest,
  onSignIn,
  onSignOut,
  onSignInPaste,
  onSignInCancel,
}: {
  server: McpServerInfo;
  context: McpRowContext;
  codemode: McpCodemodeInfo;
  toolSearchDisabled: McpResponse["toolSearchDisabled"];
  autoEnable: McpAutoEnableCodemode;
  /** Why this server cannot be changed here. */
  block: McpWriteBlock | undefined;
  /** The notice above the list that already says `block`, so the pane does not say it again. */
  blockNoticeId: string | undefined;
  /** The MCP-off notice already says the entries are listed unchecked. */
  uncheckedSaid: boolean;
  /** A global server's "This project" row (`mcpInProjectView()`), when it has one. */
  inProject: McpInProjectView | undefined;
  /** Why the project's file cannot be changed here. */
  inProjectBlock: McpWriteBlock | undefined;
  /** MCP is off by `-builtin:mcp`: changes are written, but no session connects these servers. */
  savedWhileOff: boolean;
  busy: string | null;
  controlsBusy: boolean;
  /** The last change to this server that failed. */
  actionError: McpActionFailure | null;
  /** This server's test, if the panel started one. */
  test: McpTestRun | undefined;
  /** Why it cannot be tested. */
  testBlock: McpTestBlock | undefined;
  /** This server's sign-in, if the panel started or joined one. */
  signIn: McpSignInRun | undefined;
  /** Why it cannot be signed in to, or out of. */
  signInBlock: McpTestBlock | undefined;
  signOutBlock: McpTestBlock | undefined;
  onSwitch: (server: McpServerInfo, enabled: boolean) => void;
  onSwitchInProject: (server: McpServerInfo, enabled: boolean) => void;
  onShowServer: (key: string) => void;
  onExposureChange: (server: McpServerInfo, exposure: McpExposure) => void;
  onRemove: (server: McpServerInfo) => void;
  onTest: (server: McpServerInfo) => void;
  onSignIn: (server: McpServerInfo) => void;
  onSignOut: (server: McpServerInfo) => void;
  onSignInPaste: (server: McpServerInfo, flowId: string, value: string) => void;
  onSignInCancel: (server: McpServerInfo, flowId: string) => void;
}) {
  const { t } = useI18n();
  const noteId = useId();
  const testBlockId = useId();
  const state = mcpServerRowState(server, context);
  const target = mcpServerTarget(server);
  // What a connected test listed goes under the Tools row's choice; a session lists nothing here.
  const status = server.status;
  const listed = status?.origin === "test" && status.state === "connected" && status.toolCount > 0 ? status : undefined;
  // A refused entry never connects, so nothing in it runs or is sent.
  const connects = server.invalidError === undefined;
  const http = server.transport === "http" || (server.transport === undefined && server.url !== undefined);
  const stdio = !http && (server.transport === "stdio" || server.command !== undefined);
  const reachNotice = server.exposure ? mcpExposureReachNotice(server.exposure, { codemode, toolSearchDisabled }, autoEnable) : undefined;
  const exposureId = useId();
  const inProjectNoteId = useId();
  const key = mcpServerKey(server);
  const name = revealHiddenCharacters(server.name);
  // The route never turns on an entry that references P2W_PASSWORD; turning one off still works.
  const passwordKeepsOff = !server.enabled && server.webPasswordField !== undefined;
  // An entry that is not an object has no `enabled` to write; Remove still works.
  const switchless = server.notAnObject === true;
  // The note under the controls: why they cannot be used, or, under -builtin:mcp, that a change is
  // written but no session connects its servers. Nothing when they simply work.
  // A block the notice above the list already states is not repeated here; the controls point at that notice.
  const note = block
    ? (blockNoticeId ? undefined : t(`mcp.reason.${block}`))
    : switchless
      ? t("mcp.reason.entry-not-object")
      : passwordKeepsOff
        ? t("mcp.reason.web-password")
        : savedWhileOff
          ? t("mcp.write.savedWhileOff")
          : undefined;
  const whyId = note ? noteId : block ? blockNoticeId : undefined;
  // A test, sign-in or sign-out block that is the write block is said by that notice too.
  /** The notice above that already says why, when it says this reason. */
  const saidAboveBy = (reason: McpTestBlock | undefined) => (reason !== undefined && reason === block ? blockNoticeId : undefined);
  const saidAbove = (reason: McpTestBlock | undefined) => saidAboveBy(reason) !== undefined;

  return (
    <ConfigDetailStack>
      <div className="config-detail-heading">
        <ConfigDetailHeader>
          <ConfigDetailHeaderInfo>
            <ConfigScopeTag scope={server.scope}>{scopeLabel(server.scope, t)}</ConfigScopeTag>
            <ConfigDetailTitle>{name}</ConfigDetailTitle>
          </ConfigDetailHeaderInfo>
          <ConfigDetailActions>
            <McpTestButton
              server={server}
              test={test}
              testBlock={testBlock}
              describedBy={saidAboveBy(testBlock) ?? testBlockId}
              onTest={onTest}
            />
            <ConfigButton
              variant="danger"
              size="small"
              disabled={controlsBusy || block !== undefined}
              aria-describedby={block ? whyId : undefined}
              onClick={() => onRemove(server)}
            >
              {busy === `remove:${key}` ? t("i18n.removing") : t("i18n.remove")}
            </ConfigButton>
            <ConfigSwitch
              checked={server.enabled}
              disabled={controlsBusy || block !== undefined || switchless || passwordKeepsOff}
              loading={busy === `switch:${key}`}
              describedBy={whyId}
              label={t(server.enabled ? "mcp.server.switchOff" : "mcp.server.switchOn", { name })}
              onChange={(enabled) => onSwitch(server, enabled)}
            />
          </ConfigDetailActions>
        </ConfigDetailHeader>
        {note && <div id={noteId} className="config-detail-heading-note">{note}</div>}
      </div>
      {actionError && (
        <p role="alert" className="mcp-config-line is-error">
          {t("mcp.actionFailed")} {actionFailureText(actionError, t)}
        </p>
      )}

      <ConfigDetailGrid>
        <McpStatusRow
          server={server}
          state={state}
          test={test}
          testBlock={testBlock}
          testBlockSaid={saidAbove(testBlock)}
          testBlockId={testBlockId}
        />
        {server.description !== undefined && (
          <ConfigDetailGridRow label={t("mcp.detail.description")} tone="plain">
            {revealHiddenCharacters(server.description)}
          </ConfigDetailGridRow>
        )}
        {/* The URL or Command label says the transport; it has a row of its own only without either. */}
        {target !== undefined ? (
          <ConfigDetailGridRow label={http ? t("mcp.detail.url") : t("mcp.detail.command")} tone="plain" mono className="mcp-config-code">
            {target}
          </ConfigDetailGridRow>
        ) : server.transport && (
          <ConfigDetailGridRow label={t("mcp.detail.transport")}>
            {t(`mcp.transport.${server.transport}`)}
          </ConfigDetailGridRow>
        )}
        {/* Left out when not set: the server then runs in the session's folder, with no env or headers of its own. */}
        {stdio && server.cwd !== undefined && (
          <ConfigDetailGridRow label={t("mcp.detail.cwd")} mono className="mcp-config-code">{revealHiddenCharacters(server.cwd)}</ConfigDetailGridRow>
        )}
        {stdio && server.envNames.length > 0 && (
          <ConfigDetailGridRow label={t("mcp.detail.env")}>
            <McpNameList names={server.envNames} />
          </ConfigDetailGridRow>
        )}
        {http && server.headerNames.length > 0 && (
          <ConfigDetailGridRow label={t("mcp.detail.headers")}>
            <McpNameList names={server.headerNames} />
          </ConfigDetailGridRow>
        )}
        {connects && server.commandFields.length > 0 && (
          <ConfigDetailGridRow label={t("mcp.detail.shellCommands")} tone="plain">
            <span className="mcp-config-lines">
              <span className="mcp-config-line is-warning">{t("mcp.server.commandFields")}</span>
              <McpFieldChips fields={server.commandFields} />
            </span>
          </ConfigDetailGridRow>
        )}
        {connects && server.variableReferences.length > 0 && (
          <ConfigDetailGridRow label={t("mcp.detail.variables")} tone="plain">
            <span className="mcp-config-lines">
              <span className="mcp-config-line is-warning">{t(mcpVariableReferencesKey(server))}</span>
              <span className="mcp-config-chips">
                {mcpVariableChips(server.variableReferences).map(({ variable, field }) => {
                  const label = mcpFieldLabel(field);
                  return (
                    <code key={`${variable}\0${field.kind}\0${field.name ?? ""}`} className="mcp-config-chip">
                      {t("mcp.server.variableIn", { variable, field: t(label.key, label.params) })}
                    </code>
                  );
                })}
              </span>
            </span>
          </ConfigDetailGridRow>
        )}
        {http && connects && (
          <McpSignInRow
            server={server}
            run={signIn}
            block={signInBlock}
            signOutBlock={signOutBlock}
            blockSaidBy={saidAboveBy(signInBlock)}
            signOutBlockSaidBy={saidAboveBy(signOutBlock)}
            controlsBusy={controlsBusy}
            signingOut={busy === `sign-out:${key}`}
            onSignIn={onSignIn}
            onSignOut={onSignOut}
            onPaste={onSignInPaste}
            onCancel={onSignInCancel}
          />
        )}
        {(server.exposure || listed) && (
          <ConfigDetailGridRow label={t("mcp.detail.exposure")} tone="plain">
            <span className="mcp-config-lines">
              {server.exposure && (
                <>
                  <span className="mcp-exposure-choice">
                    <select
                      className="mcp-add-input mcp-exposure-select"
                      aria-label={t("mcp.exposure.label", { name })}
                      aria-describedby={[exposureId, block ? whyId : null].filter(Boolean).join(" ")}
                      value={server.exposure}
                      disabled={controlsBusy || block !== undefined}
                      onChange={(event) => {
                        const exposure = event.target.value as McpExposure;
                        if (exposure !== server.exposure) onExposureChange(server, exposure);
                      }}
                    >
                      {MCP_EXPOSURE_OPTIONS.map((exposure) => (
                        <option key={exposure} value={exposure}>
                          {exposure === "codemode"
                            ? t("mcp.exposure.optionDefault", { label: t(MCP_EXPOSURE_SHORT_KEYS[exposure]) })
                            : t(MCP_EXPOSURE_SHORT_KEYS[exposure])}
                        </option>
                      ))}
                    </select>
                    {busy === `exposure:${key}` && <span role="status" className="mcp-config-line is-dim">{t("i18n.saving")}</span>}
                  </span>
                  <span id={exposureId} className="mcp-config-line">{t(MCP_EXPOSURE_KEYS[server.exposure])}</span>
                  {server.toolExposureCount !== undefined && (
                    <span className="mcp-config-line is-dim">{t("mcp.exposure.toolOverrides", { count: server.toolExposureCount })}</span>
                  )}
                  {reachNotice && <span className="mcp-config-line is-warning">{noticeText(reachNotice, t)}</span>}
                </>
              )}
              {listed && <McpTestToolList status={listed} serverExposure={server.exposure} />}
            </span>
          </ConfigDetailGridRow>
        )}
        {inProject && (
          <ConfigDetailGridRow label={t("mcp.detail.inProject")} tone="plain">
            <span className="mcp-config-lines">
              {inProject.kind === "override" ? (
                <>
                  <span className="mcp-config-line">
                    {inProject.applies ? t("mcp.inProject.overridden", { keys: inProject.keys.join(", ") }) : t("mcp.inProject.refused")}
                  </span>
                  <span>
                    <ConfigButton size="small" onClick={() => onShowServer(inProject.key)}>{t("mcp.inProject.show")}</ConfigButton>
                  </span>
                </>
              ) : (
                <>
                  <span>
                    <ConfigButton
                      size="small"
                      disabled={controlsBusy || inProjectBlock !== undefined || passwordKeepsOff}
                      aria-describedby={[inProjectNoteId, inProjectBlock || passwordKeepsOff ? whyId : null].filter(Boolean).join(" ")}
                      onClick={() => onSwitchInProject(server, !server.enabled)}
                    >
                      {busy === `in-project:${key}`
                        ? t("i18n.saving")
                        : t(server.enabled ? "mcp.inProject.turnOff" : "mcp.inProject.turnOn")}
                    </ConfigButton>
                  </span>
                  <span id={inProjectNoteId} className="mcp-config-line is-dim">{t("mcp.inProject.saved")}</span>
                </>
              )}
            </span>
          </ConfigDetailGridRow>
        )}
        <ConfigDetailGridRow label={t("mcp.detail.file")} tone="dim" mono className="mcp-config-code">
          {displayMcpPath(server.sourcePath)}
        </ConfigDetailGridRow>
      </ConfigDetailGrid>

      <div className="mcp-config-lines">
        {mcpServerHasHiddenCharacters(server) && (
          <p className="mcp-config-line is-warning">{t("mcp.server.hiddenCharacters")}</p>
        )}
        {!server.validated && !uncheckedSaid && <p className="mcp-config-line is-warning">{t("mcp.server.unchecked")}</p>}
        {server.replacesGlobal && <p className="mcp-config-line is-warning">{t("mcp.server.replacesGlobal")}</p>}
        {server.override && <p className="mcp-config-line">{noticeText(mcpOverrideNotice(server.override.keys), t)}</p>}
        {server.shadowedByProject && state !== "replaced" && (
          <p className="mcp-config-line">{t("mcp.server.shadowedByProject")}</p>
        )}
        {server.overriddenByProject && state !== "overridden" && (
          <p className="mcp-config-line">{t("mcp.server.overriddenByProject")}</p>
        )}
        {server.masked && <p className="mcp-config-line is-dim">{t("mcp.server.masked")}</p>}
      </div>
    </ConfigDetailStack>
  );
}
