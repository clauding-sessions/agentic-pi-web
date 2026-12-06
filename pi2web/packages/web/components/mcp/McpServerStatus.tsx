// Settings › MCP status of a server: the field chips, the Test button, and what the last Test or session found.

import { useEffect, useRef } from "react";
import type { McpConfigFieldRef, McpServerInfo, McpServerStatus, McpSessionStatus } from "@pi2web/shared/mcp-api-types";
import { useI18n } from "@/hooks/useI18n";
import { displayMcpPath, mcpFieldLabel, revealHiddenCharacters } from "@/lib/mcp-settings/mcp-server-display";
import { focusIfLost } from "@/lib/layout/stacked-dialog";
import { ConfigButton } from "@/components/settings-ui/ConfigControls";
import { ConfigDetailGridRow } from "@/components/SettingsUi";
import {
  MCP_TEST_BLOCK_KEYS,
  MCP_TEST_REFUSAL_KEYS,
  MCP_TEST_SERIAL_KEY,
  mcpSeconds,
  type McpTestBlock,
  type McpTestRun,
  mcpTestStateView,
  mcpTestSummaryKey,
} from "@/lib/mcp-settings/test-runs";
import { MCP_EXPOSURE_SHORT_KEYS, mcpSessionStateView, mcpSessionSummaryKey } from "@/lib/mcp-settings/groups";
import {
  mcpRowStateDetailKey,
  mcpRowStateLabelKey,
  mcpRowStateTone,
  type McpServerRowState,
  type McpStateTone,
  mcpStatusRowState,
  mcpStatusTimeText,
} from "@/lib/mcp-settings/rows";
import type { McpActionFailure } from "@/lib/api/mcp";
import type { Translate } from "@/lib/i18n/types";
import { failureText } from "@/lib/mcp-settings/messages";

/** A server's stderr as lines, each with its hidden characters escaped; the line breaks stay. */
function revealLines(text: string): string {
  return text.split(/\r?\n/).map(revealHiddenCharacters).join("\n");
}

/** Why a test request did not answer with a result, in a test's words where the reason has them. */
function testFailureText(failure: McpActionFailure, t: Translate): string {
  if (failure.timedOut) return t("mcp.test.requestTimedOut");
  const key = failure.reason ? MCP_TEST_REFUSAL_KEYS[failure.reason] : undefined;
  return key ? t(key) : failureText(failure, t);
}

/** A status's error and the stderr tail it kept, as the server's text with its hidden characters escaped. */
function McpStatusOutput({ error, stderr }: { error?: string; stderr?: string }) {
  const { t } = useI18n();
  return (
    <>
      {error && (
        <span className="mcp-config-line is-error">
          {t("mcp.test.error")} <code className="mcp-config-chip">{revealHiddenCharacters(error)}</code>
        </span>
      )}
      {stderr && (
        <>
          <span className="mcp-config-line is-dim">{t("mcp.test.stderr")}</span>
          <pre className="mcp-test-output">{revealLines(stderr)}</pre>
        </>
      )}
    </>
  );
}

/**
 * The last known status: a test's or an open session's. `showState` adds the
 * status's own state word, needed only when the entry's state came from
 * elsewhere (a switched-off entry that was tested, a connection a session
 * closed since).
 */
function McpStatusLines({ status, showState, entryCwd }: { status: McpServerStatus; showState: boolean; entryCwd: string | undefined }) {
  return status.origin === "session"
    ? <McpSessionStatusLines status={status} showState={showState} />
    : <McpTestStatusLines status={status} showState={showState} entryCwd={entryCwd} />;
}

/** A status's state word, before its summary. */
function McpStatusStateWord({ view }: { view: { key: string; tone: McpStateTone } }) {
  const { t } = useI18n();
  return <><span className={`mcp-config-state is-${view.tone}`}>{t(view.key)}</span>{" "}</>;
}

/**
 * What the last test found: when and how long, the error and stderr, and what
 * the server said about itself; that it offers resources when it does, and
 * the folder a stdio server ran in unless the Working directory row names
 * that very folder.
 */
function McpTestStatusLines({
  status,
  showState,
  entryCwd,
}: {
  status: McpServerStatus & { origin: "test" };
  showState: boolean;
  /** The entry's own `cwd`, as written. */
  entryCwd: string | undefined;
}) {
  const { t, locale } = useI18n();
  const time = mcpStatusTimeText(status.testedAt, locale);
  const info = status.serverInfo;
  return (
    <>
      <span className="mcp-config-line">
        {showState && <McpStatusStateWord view={mcpTestStateView(status)} />}
        {t(mcpTestSummaryKey(status), { count: status.toolCount, seconds: mcpSeconds(status.durationMs), time })}
      </span>
      <McpStatusOutput error={status.error} stderr={status.stderr} />
      {info && (
        <span className="mcp-config-line is-dim">
          {t("mcp.test.serverInfo", { name: revealHiddenCharacters(info.title ?? info.name), version: revealHiddenCharacters(info.version) })}
        </span>
      )}
      {status.resources && <span className="mcp-config-line is-dim">{t("mcp.test.resources")}</span>}
      {status.cwd !== undefined && status.cwd !== entryCwd && (
        <span className="mcp-config-line is-dim">{t("mcp.test.ranIn", { path: displayMcpPath(status.cwd) })}</span>
      )}
      {status.queuedMs !== undefined && status.queuedMs >= 500 && (
        <span className="mcp-config-line is-dim">{t("mcp.test.queued", { seconds: mcpSeconds(status.queuedMs) })}</span>
      )}
    </>
  );
}

/**
 * What an open session last saw: its state, the folder of the session that
 * reported it (a global stdio server runs in each session's own), when, and
 * why where it says: the error and stderr, or the extension that holds the
 * name. A connection the session has closed since says when it closed.
 */
function McpSessionStatusLines({ status, showState }: { status: McpSessionStatus; showState: boolean }) {
  const { t, locale } = useI18n();
  const time = mcpStatusTimeText(status.updatedAt, locale);
  const closedTime = status.closedAt === undefined ? undefined : mcpStatusTimeText(status.closedAt, locale);
  return (
    <>
      <span className="mcp-config-line">
        {showState && <McpStatusStateWord view={mcpSessionStateView(status)} />}
        {t(mcpSessionSummaryKey(status), { path: displayMcpPath(status.cwd), time, ...(closedTime === undefined ? {} : { closedTime }) })}
      </span>
      {status.conflict !== undefined && (
        <span className="mcp-config-line is-error">
          {t("mcp.session.conflictOwner")} <code className="mcp-config-chip">{displayMcpPath(status.conflict)}</code>
        </span>
      )}
      <McpStatusOutput error={status.error} stderr={status.stderr} />
    </>
  );
}

/** The tools a connected test listed, read-only: name, whether the server marks it read-only, an exposure of its own, and its description's first line. */
export function McpTestToolList({ status, serverExposure }: { status: McpServerStatus & { origin: "test" }; serverExposure: McpServerInfo["exposure"] }) {
  const { t } = useI18n();
  const notShown = status.toolCount - status.tools.length;
  return (
    <span className="mcp-config-lines">
      <ul className="mcp-test-tools">
        {status.tools.map((tool, index) => (
          <li key={`${index}\0${tool.name}`} className="mcp-test-tool">
            <span className="mcp-config-chips">
              <code className="mcp-config-chip">{revealHiddenCharacters(tool.name)}</code>
              {tool.readOnly && <span className="mcp-test-tool-tag">{t("mcp.test.readOnly")}</span>}
              {tool.exposure !== (serverExposure ?? "codemode") && (
                <span className="mcp-test-tool-tag">{t(MCP_EXPOSURE_SHORT_KEYS[tool.exposure])}</span>
              )}
            </span>
            {tool.description && <span className="mcp-config-line is-dim">{revealHiddenCharacters(tool.description)}</span>}
          </li>
        ))}
      </ul>
      {notShown > 0 && <span className="mcp-config-line is-dim">{t("mcp.test.moreTools", { count: notShown })}</span>}
    </span>
  );
}

/**
 * Test, in the detail header: one connection through `POST /api/mcp/test`. It
 * writes no file, so a change on its way does not hold it; disabled while its
 * test runs, or where the route would refuse it, pointing at that reason in
 * the Status row.
 */
export function McpTestButton({
  server,
  test,
  testBlock,
  describedBy,
  onTest,
}: {
  server: McpServerInfo;
  test: McpTestRun | undefined;
  testBlock: McpTestBlock | undefined;
  /** The id of the line that says why Test cannot be used: the Status row's, or the notice above the list. */
  describedBy: string;
  onTest: (server: McpServerInfo) => void;
}) {
  const { t } = useI18n();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const running = test?.running === true;
  // The button is disabled while its test runs, which drops focus to the page
  // behind Settings; it gets it back once the answer is in, only from there.
  const wasRunningRef = useRef(running);
  useEffect(() => {
    const wasRunning = wasRunningRef.current;
    wasRunningRef.current = running;
    if (wasRunning && !running) focusIfLost(document, buttonRef.current);
  }, [running]);
  return (
    <ConfigButton
      ref={buttonRef}
      size="small"
      disabled={running || testBlock !== undefined}
      aria-busy={running || undefined}
      aria-describedby={testBlock ? describedBy : undefined}
      onClick={() => onTest(server)}
    >
      {running ? t("mcp.test.testing") : t("mcp.test.button")}
    </ConfigButton>
  );
}

/**
 * The Status row: the entry's state, why a refused entry is refused, then
 * what the last test or open session saw, what to do about it where the label
 * does not say (`mcpRowStateDetailKey()`), why Test cannot be used, and what
 * the last test request did. The status's own state word is left out when
 * that status is what gave the entry its state, which the label has just
 * said. Test points at the line saying why it cannot be used: the refusal's
 * own line for a refused entry or one that references P2W_PASSWORD, which
 * would otherwise be said twice.
 */
export function McpStatusRow({
  server,
  state,
  test,
  testBlock,
  testBlockSaid,
  testBlockId,
}: {
  server: McpServerInfo;
  state: McpServerRowState;
  test: McpTestRun | undefined;
  testBlock: McpTestBlock | undefined;
  /** A notice above the list already says why Test cannot be used, and Test points at it. */
  testBlockSaid: boolean;
  testBlockId: string;
}) {
  const { t } = useI18n();
  const status = server.status;
  const stateDetail = mcpRowStateDetailKey(state);
  // The refusal's own line, when it already says why Test cannot be used.
  const blockSaidBy = testBlock === "invalid" && state === "invalid"
    ? "state"
    : testBlock === "web-password" && server.webPasswordField !== undefined
      ? "password"
      : undefined;
  return (
    <ConfigDetailGridRow label={t("i18n.status")} tone="plain">
      <span className="mcp-config-lines">
        <span className={`mcp-config-state is-${mcpRowStateTone(state)}`}>{t(mcpRowStateLabelKey(state, status))}</span>
        {state === "invalid" && (
          <span id={blockSaidBy === "state" ? testBlockId : undefined} className="mcp-config-line is-warning">
            {t("mcp.server.invalid")} <code className="mcp-config-chip">{revealHiddenCharacters(server.invalidError ?? "")}</code>
          </span>
        )}
        {/* Whatever the state: it is also why a web-password entry's state has no sentence of its own. */}
        {server.webPasswordField && (
          <span id={blockSaidBy === "password" ? testBlockId : undefined} className="mcp-config-line is-warning">
            {t("mcp.server.webPassword")} <McpFieldChips fields={[server.webPasswordField]} />
          </span>
        )}
        {status
          ? <McpStatusLines status={status} showState={mcpStatusRowState(status) !== state} entryCwd={server.cwd} />
          : !testBlock && <span className="mcp-config-line is-dim">{t("mcp.test.never")}</span>}
        {/* After the status lines: what to expect or do about what they report. */}
        {stateDetail && <span className="mcp-config-line">{t(stateDetail)}</span>}
        {test?.queueTimedOut && <span role="alert" className="mcp-config-line is-error">{t("mcp.test.queueTimedOut")}</span>}
        {test?.error && (
          <span role="alert" className="mcp-config-line is-error">
            {t("mcp.test.requestFailed")} {testFailureText(test.error, t)}
          </span>
        )}
        {testBlock && !blockSaidBy && !testBlockSaid && (
          <span id={testBlockId} className="mcp-config-line is-dim">{t(MCP_TEST_BLOCK_KEYS[testBlock])}</span>
        )}
        {/* Its own line, so no locale has to join two sentences with a space. */}
        {!testBlock && server.commandFields.length > 0 && <span className="mcp-config-line is-dim">{t(MCP_TEST_SERIAL_KEY)}</span>}
      </span>
    </ConfigDetailGridRow>
  );
}

export function McpFieldChips({ fields }: { fields: readonly McpConfigFieldRef[] }) {
  const { t } = useI18n();
  return (
    <span className="mcp-config-chips">
      {fields.map((field) => {
        const label = mcpFieldLabel(field);
        return (
          <code key={`${field.kind}\0${field.name ?? ""}`} className="mcp-config-chip">
            {t(label.key, label.params)}
          </code>
        );
      })}
    </span>
  );
}
