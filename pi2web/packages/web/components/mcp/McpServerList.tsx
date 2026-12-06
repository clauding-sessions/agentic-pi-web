// Settings › MCP list: the Code mode row and each scope's group of servers with its group switch.

import type { Ref } from "react";
import type { McpCodemodeInfo } from "@pi2web/shared/mcp-api-responses";
import type { McpScope, McpServerInfo } from "@pi2web/shared/mcp-api-types";
import { useI18n } from "@/hooks/useI18n";
import { revealHiddenCharacters } from "@/lib/mcp-settings/mcp-server-display";
import { ConfigSidebarGroupLabel, ConfigSidebarGroupStatus, ConfigSidebarGroupSwitch, ConfigSidebarItem, ConfigSidebarText, ConfigStatusDot } from "@/components/SettingsUi";
import { mcpGroupSwitchChecked, type McpWriteBlock } from "@/lib/mcp-settings/switches";
import { MCP_CODEMODE_STATE_KEYS, mcpCodemodeRowState, mcpCodemodeTone } from "@/lib/mcp-settings/codemode";
import { mcpGroupCounts, mcpGroupEmptyKey, type McpServerGroup } from "@/lib/mcp-settings/groups";
import {
  MCP_CODEMODE_SELECTION,
  MCP_ROW_STATE_BADGE_KEYS,
  type McpRowContext,
  mcpRowStateLabelKey,
  mcpRowStateTone,
  mcpServerKey,
  mcpServerRowState,
  mcpStatusDot,
} from "@/lib/mcp-settings/rows";
import { scopeLabel } from "@/lib/settings/settings-ui";
import type { Translate } from "@/lib/i18n/types";
import type { McpGroupStatus } from "@/lib/mcp-settings/view-state";
import { actionFailureText } from "@/lib/mcp-settings/messages";

export function McpCodemodeRow({
  codemode,
  active,
  rowRef,
  onSelect,
}: {
  codemode: McpCodemodeInfo;
  active: boolean;
  /** Set to this row's button while it is the selected one. */
  rowRef: Ref<HTMLButtonElement>;
  onSelect: (key: string) => void;
}) {
  const { t } = useI18n();
  const state = mcpCodemodeRowState(codemode);
  const stateText = t(MCP_CODEMODE_STATE_KEYS[state]);
  return (
    <ConfigSidebarItem
      ref={active ? rowRef : undefined}
      active={active}
      aria-label={t("mcp.codemode.rowLabel", { state: stateText })}
      onClick={() => onSelect(MCP_CODEMODE_SELECTION)}
    >
      <ConfigStatusDot {...mcpStatusDot(mcpCodemodeTone(state))} />
      <ConfigSidebarText className="is-grow">{t("mcp.codemode.title")}</ConfigSidebarText>
      <span className={`mcp-sidebar-badge is-${mcpCodemodeTone(state)}`}>{stateText}</span>
    </ConfigSidebarItem>
  );
}

/** What a group switch left undone, as the lines under the group's heading. */
function groupStatusText(status: McpGroupStatus, t: Translate): { note?: string; error?: string } {
  const note = status.keptOff > 0 ? t("mcp.groupKeptOff", { count: status.keptOff }) : undefined;
  const error = status.error
    ? `${t("mcp.actionFailed")} ${actionFailureText(status.error, t)}`
    : status.failures.length > 0
      ? [
          t("mcp.bulkFailed", { count: status.failures.length, total: status.total }),
          ...status.failures.map(({ name, failure }) => `${revealHiddenCharacters(name)}: ${actionFailureText(failure, t)}`),
        ].join("\n")
      : undefined;
  return { ...(note ? { note } : {}), ...(error ? { error } : {}) };
}

export function McpServerGroupList({
  group,
  context,
  selected,
  selectedRowRef,
  block,
  blockNoticeId,
  busy,
  controlsBusy,
  status,
  onSelect,
  onGroupSwitch,
}: {
  group: McpServerGroup;
  context: McpRowContext;
  selected: string | null;
  /** Set to the selected row's button, when it is in this group. */
  selectedRowRef: Ref<HTMLButtonElement>;
  /** Why the group's servers cannot be changed here. */
  block: McpWriteBlock | undefined;
  /** The notice above the list that says so. */
  blockNoticeId: string | undefined;
  busy: string | null;
  controlsBusy: boolean;
  status: McpGroupStatus | null;
  onSelect: (key: string) => void;
  onGroupSwitch: (scope: McpScope, servers: McpServerInfo[], enabled: boolean) => void;
}) {
  const { t } = useI18n();
  const { enabled, total } = mcpGroupCounts(group.servers);
  // On only while every server it can turn on is: a partial group reads as off beside its count, and one
  // click completes it; an entry it never turns on (P2W_PASSWORD, not an object) cannot hold it off.
  const checked = mcpGroupSwitchChecked(group.servers);
  const emptyKey = mcpGroupEmptyKey(group);
  const statusText = status ? groupStatusText(status, t) : undefined;
  return (
    <div className="config-sidebar-group">
      <ConfigSidebarGroupLabel
        aside={total > 0 ? (
          <ConfigSidebarGroupSwitch
            enabled={enabled}
            total={total}
            checked={checked}
            disabled={controlsBusy || block !== undefined}
            loading={busy === `group:${group.scope}`}
            describedBy={block ? blockNoticeId : undefined}
            label={t(checked ? "mcp.groupSwitchOn" : "mcp.groupSwitchOff", { group: scopeLabel(group.scope, t) })}
            onChange={(next) => onGroupSwitch(group.scope, group.servers, next)}
          />
        ) : undefined}
      >
        {scopeLabel(group.scope, t)}
      </ConfigSidebarGroupLabel>
      {statusText && <ConfigSidebarGroupStatus note={statusText.note} error={statusText.error} />}
      {emptyKey && <div className="mcp-sidebar-group-empty">{t(emptyKey)}</div>}
      {group.servers.map((server) => {
        const key = mcpServerKey(server);
        const state = mcpServerRowState(server, context);
        const tone = mcpRowStateTone(state);
        const badgeKey = MCP_ROW_STATE_BADGE_KEYS[state];
        const name = revealHiddenCharacters(server.name);
        return (
          <ConfigSidebarItem
            key={key}
            ref={selected === key ? selectedRowRef : undefined}
            active={selected === key}
            // The dot is aria-hidden, so the state is part of the row's name.
            aria-label={t("mcp.rowLabel", { name, state: t(mcpRowStateLabelKey(state, server.status)) })}
            onClick={() => onSelect(key)}
          >
            <ConfigStatusDot {...mcpStatusDot(tone)} />
            <ConfigSidebarText className={`is-grow${tone === "on" ? "" : " is-muted"}`}>{name}</ConfigSidebarText>
            {badgeKey && <span className={`mcp-sidebar-badge is-${tone}`}>{t(badgeKey)}</span>}
          </ConfigSidebarItem>
        );
      })}
    </div>
  );
}
