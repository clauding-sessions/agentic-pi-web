// Settings › MCP's words for a notice and for a failed load or change (components/mcp/McpConfigView.tsx).

import { displayMcpPath } from "@/lib/mcp-settings/mcp-server-display";
import type { McpNoticeText } from "@/lib/mcp-settings/groups";
import type { McpActionFailure, McpLoadFailure } from "@/lib/api/mcp";
import type { Translate } from "@/lib/i18n/types";

/** A path as the panel shows it: the home folder as `~`, hidden characters escaped. */
/** A notice's text, with any `path` parameter shown as `displayMcpPath()` shows it. */
export function noticeText({ key, params }: McpNoticeText, t: Translate): string {
  if (!params) return t(key);
  return t(key, params.path === undefined ? params : { ...params, path: displayMcpPath(params.path) });
}

/** A refusal's translated reason, or for an internal or network failure its diagnostic. */
export function failureText(failure: McpLoadFailure, t: Translate): string {
  if (failure.timedOut) return t("mcp.loadTimedOut");
  return failure.reason && failure.reason !== "internal" ? t(`mcp.reason.${failure.reason}`) : failure.error;
}

/** The same for a change, whose timeout means it may have landed. */
export function actionFailureText(failure: McpActionFailure, t: Translate): string {
  if (failure.timedOut) return t("mcp.actionTimedOut");
  return failureText(failure, t);
}
