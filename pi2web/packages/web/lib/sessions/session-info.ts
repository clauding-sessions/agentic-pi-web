// What the top bar's session stats button and its info panel show: plain rows and
// texts from the chat's reported stats, so the views only lay them out.

import type { ContextUsage, SessionStatsInfo } from "@/lib/pi-types";
import type { Translate } from "@/lib/i18n/types";
import type { SessionInfo } from "@/lib/types";
import { formatActiveDuration, formatCompactCount, formatCostShort } from "@/lib/sessions/session-stats-format";

/** A row of the panel's session or project section that can be copied. */
export type SessionCopyField = "file" | "id" | "projectDir" | "gitBranch" | "gitWorktree";

export interface CopyableRow {
  label: string;
  value: string;
  copyField: SessionCopyField | null;
}

/** A label and its value. */
export type StatRow = [string, string];

export const COPY_TITLE_KEY: Record<SessionCopyField, string> = {
  file: "session.copyFile",
  id: "session.copyId",
  projectDir: "session.copyProjectDir",
  gitBranch: "session.copyGitBranch",
  gitWorktree: "session.copyGitWorktree",
};

export interface StatsButtonSummary {
  costText: string | null;
  contextColor: string;
  desktopContextText: string | null;
  mobileContextText: string | null;
  tooltip: string;
  hasMobileValues: boolean;
}

/** The stats button's texts: context fill (colored past 70% and 90%), cost, and its tooltip. */
export function statsButtonSummary(
  stats: SessionStatsInfo | null,
  contextUsage: ContextUsage | null,
  translate: Translate,
  locale: string,
): StatsButtonSummary {
  const tokens = stats?.tokens;
  const cost = stats?.cost ?? 0;
  const costText = formatCostShort(cost);

  let contextColor = "var(--text-muted)";
  let desktopContextText: string | null = null;
  let mobileContextText: string | null = null;
  if (contextUsage?.contextWindow) {
    const percent = contextUsage.percent;
    if (percent !== null && percent > 90) contextColor = "var(--danger)";
    else if (percent !== null && percent > 70) contextColor = "rgba(234,179,8,0.95)";
    desktopContextText = percent !== null
      ? `${percent.toFixed(0)}% / ${formatCompactCount(contextUsage.contextWindow)}`
      : `? / ${formatCompactCount(contextUsage.contextWindow)}`;
    mobileContextText = percent !== null ? `${percent.toFixed(0)}%` : null;
  }

  const tooltipParts: string[] = [];
  if (tokens) {
    tooltipParts.push(`${translate("session.input")}: ${tokens.input.toLocaleString(locale)}`);
    tooltipParts.push(`${translate("session.output")}: ${tokens.output.toLocaleString(locale)}`);
    tooltipParts.push(`${translate("session.cacheRead")}: ${tokens.cacheRead.toLocaleString(locale)}`);
    tooltipParts.push(`${translate("session.cacheWrite")}: ${tokens.cacheWrite.toLocaleString(locale)}`);
    if (cost > 0) tooltipParts.push(`${translate("session.cost")}: $${cost.toFixed(4)}`);
  }
  if (contextUsage?.contextWindow) {
    const percent = contextUsage.percent;
    tooltipParts.push(`${translate("session.context")}: ${percent !== null ? `${percent.toFixed(1)}%` : "?"} / ${contextUsage.contextWindow.toLocaleString(locale)}`);
  }
  const hasMobileValues = Boolean(
    (tokens && (tokens.input > 0 || tokens.output > 0))
    || costText
    || mobileContextText,
  );
  return { costText, contextColor, desktopContextText, mobileContextText, tooltip: tooltipParts.join("  |  "), hasMobileValues };
}

/** Cache reads over all input-class tokens (input, cache writes, cache reads); null without cache use. */
export function cacheHitRate(tokens: SessionStatsInfo["tokens"]): number | null {
  const cached = tokens.cacheRead + tokens.cacheWrite;
  const inputClass = cached + tokens.input;
  if (cached <= 0 || inputClass <= 0) return null;
  return tokens.cacheRead / inputClass * 100;
}

export interface SessionInfoSections {
  sessionRows: CopyableRow[];
  projectRows: CopyableRow[];
  messageRows: StatRow[];
  tokenRows: StatRow[];
}

/** The info panel's sections. `contextUsage` is the live one, else the stats' own. */
export function sessionInfoSections(
  stats: SessionStatsInfo,
  session: SessionInfo | null,
  contextUsage: ContextUsage | null,
  translate: Translate,
  locale: string,
): SessionInfoSections {
  const totalActiveMs = stats.totalActiveMs ?? 0;
  const sessionRows: CopyableRow[] = [
    ...(stats.sessionName ? [{ label: translate("session.name"), value: stats.sessionName, copyField: null }] : []),
    { label: translate("session.file"), value: stats.sessionFile ?? translate("session.inMemory"), copyField: "file" },
    { label: translate("session.id"), value: stats.sessionId, copyField: "id" },
    ...(totalActiveMs > 0 ? [{ label: translate("session.totalActive"), value: formatActiveDuration(totalActiveMs), copyField: null }] : []),
  ];
  const projectRows: CopyableRow[] = [
    ...(session ? [{ label: translate("session.projectDir"), value: session.projectRoot ?? session.cwd, copyField: "projectDir" as const }] : []),
    ...(session?.branch ? [{ label: translate("session.gitBranch"), value: session.branch, copyField: "gitBranch" as const }] : []),
    ...(session?.isWorktree ? [{ label: translate("session.gitWorktree"), value: session.cwd, copyField: "gitWorktree" as const }] : []),
  ];
  const messageRows: StatRow[] = [
    [translate("session.user"), stats.userMessages.toLocaleString(locale)],
    [translate("session.assistant"), stats.assistantMessages.toLocaleString(locale)],
    [translate("session.toolCalls"), stats.toolCalls.toLocaleString(locale)],
    [translate("session.toolResults"), stats.toolResults.toLocaleString(locale)],
    [translate("session.total"), stats.totalMessages.toLocaleString(locale)],
  ];
  const { tokens } = stats;
  const ctx = contextUsage ?? stats.contextUsage;
  const hitRate = cacheHitRate(tokens);
  const tokenRows: StatRow[] = [
    [translate("session.input"), tokens.input.toLocaleString(locale)],
    [translate("session.output"), tokens.output.toLocaleString(locale)],
    ...(tokens.cacheRead > 0 ? [[translate("session.cacheRead"), tokens.cacheRead.toLocaleString(locale)] as StatRow] : []),
    ...(tokens.cacheWrite > 0 ? [[translate("session.cacheWrite"), tokens.cacheWrite.toLocaleString(locale)] as StatRow] : []),
    [translate("session.total"), tokens.total.toLocaleString(locale)],
    ...(stats.cost > 0 ? [[translate("session.cost"), `$${stats.cost.toFixed(4)}`] as StatRow] : []),
    ...(ctx?.contextWindow ? [[translate("session.context"), `${ctx.percent !== null ? `${ctx.percent.toFixed(1)}%` : "?"} / ${formatCompactCount(ctx.contextWindow)}`] as StatRow] : []),
    ...(hitRate !== null ? [[translate("session.cacheHitRate"), `${hitRate.toFixed(1)}%`] as StatRow] : []),
  ];
  return { sessionRows, projectRows, messageRows, tokenRows };
}
