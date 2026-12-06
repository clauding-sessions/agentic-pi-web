// Settings › MCP switches: when writes are off, the in-project view and which servers a group switch turns on or off.

import type { McpAvailability, McpRefusalReason, McpResponse } from "@pi2web/shared/mcp-api-responses";
import type { McpOverrideKey, McpScope, McpServerInfo } from "@pi2web/shared/mcp-api-types";
import { itemsToSwitch } from "@/lib/settings/settings-ui";
import { mcpProjectServersLoad, mcpServerKey } from "./rows";

/**
 * Whether MCP being off leaves the panel read-only, as `POST /api/mcp`
 * decides: the operator turned it off (`PI_WEB_DISABLE_MCP`), or the SDK's
 * MCP modules cannot load, so nothing could be checked. `-builtin:mcp` does
 * not: a project can turn it back on, and whether a global switch works must
 * not depend on the folder Settings was opened from.
 */
export function mcpWritesOff(mcp: McpAvailability): boolean {
  return !mcp.available && mcp.reason !== "builtin-disabled";
}

/** Why the panel cannot change a server of a scope; each is also a refusal reason the route gives. */
export type McpWriteBlock = Extract<McpRefusalReason, "mcp-off" | "project-untrusted" | "trust-unreadable">;

/**
 * Why no server of `scope` can be changed here, or undefined when they can:
 * MCP is off (`mcpWritesOff()`), or for the project, no decision trusts it
 * (the rule sessions read its file by, `mcpProjectServersLoad()`) or
 * `trust.json` cannot be read.
 */
export function mcpWriteBlock(scope: McpScope, data: Pick<McpResponse, "mcp" | "project">): McpWriteBlock | undefined {
  if (mcpWritesOff(data.mcp)) return "mcp-off";
  if (scope === "project") {
    if (!data.project?.trust) return "trust-unreadable";
    if (!mcpProjectServersLoad(data.project)) return "project-untrusted";
  }
  return undefined;
}

/** What a global server's "This project" row offers: a link to the project's override of it, or a switch for the project alone. */
export type McpInProjectView =
  | { kind: "switch" }
  /** `applies` is false for an override pi refuses, which leaves the global server as it is. */
  | { kind: "override"; key: string; keys: McpOverrideKey[]; applies: boolean };

/**
 * The "This project" row of a global server, Settings' counterpart of `/mcp`'s
 * "Enable / Disable in this project" (pi 1.0.1): only while a project whose
 * file sessions read is listed (`mcpProjectServersLoad()`) and the server is
 * one pi loads, since an override of anything else is skipped. A project
 * entry of the name is linked instead when it overrides the server, and the
 * row is left out when it is a server of its own (it replaces this one, or pi
 * refuses it) or the project file cannot be listed.
 */
export function mcpInProjectView(
  server: McpServerInfo,
  data: Pick<McpResponse, "project" | "servers" | "files">,
): McpInProjectView | undefined {
  if (server.scope !== "global" || server.invalidError !== undefined || server.notAnObject) return undefined;
  if (!mcpProjectServersLoad(data.project)) return undefined;
  const file = data.files.find((item) => item.scope === "project");
  if (!file || file.problems.some((problem) => problem.reason !== "auto-enable-codemode-invalid")) return undefined;
  const entry = data.servers.find((item) => item.scope === "project" && item.name === server.name);
  if (!entry) return { kind: "switch" };
  if (!entry.override) return undefined;
  return { kind: "override", key: mcpServerKey(entry), keys: entry.override.keys, applies: server.overriddenByProject === true };
}

/** The sentence a notice adds when what it reports also keeps the panel from changing servers. */
export const MCP_READ_ONLY_KEYS: Record<McpWriteBlock, string> = {
  "mcp-off": "mcp.readOnly.mcp-off",
  "project-untrusted": "mcp.readOnly.project-untrusted",
  "trust-unreadable": "mcp.readOnly.trust-unreadable",
};

type McpSwitchable = Pick<McpServerInfo, "enabled" | "webPasswordField" | "notAnObject">;

/** Whether a switch can change the entry at all: one that is not an object has no `enabled` to write. */
function mcpServerSwitchable(server: McpSwitchable): boolean {
  return server.notAnObject !== true;
}

/** Whether a switch may turn the entry on: the route refuses one that references P2W_PASSWORD. */
function mcpServerCanTurnOn(server: McpSwitchable): boolean {
  return mcpServerSwitchable(server) && server.webPasswordField === undefined;
}

/**
 * What a group switch sends: the servers not already as asked, as
 * `itemsToSwitch()` picks them, except that one referencing P2W_PASSWORD
 * is never turned on (the route refuses it) and an entry that is not an object
 * is never sent (nothing in it can be switched); `keptOff` counts the
 * P2W_PASSWORD ones, for the note under the heading.
 */
export function mcpGroupSwitchTargets<T extends McpSwitchable>(servers: readonly T[], enabled: boolean): { targets: T[]; keptOff: number } {
  const sendable = enabled ? mcpServerCanTurnOn : mcpServerSwitchable;
  return {
    targets: itemsToSwitch(servers, enabled, (server) => server.enabled).filter(sendable),
    keptOff: enabled ? servers.filter((server) => !server.enabled && mcpServerSwitchable(server) && !mcpServerCanTurnOn(server)).length : 0,
  };
}

/**
 * Whether a group switch reads on: some server is on, and every server it
 * could turn on is. That is the Skills and Plugins rule (on only while every
 * row is) over the servers the switch can change: an entry referencing
 * P2W_PASSWORD that is off, which it never turns on, or one that is not an
 * object would otherwise keep the group partial for good, so the switch would
 * always read off, every click would ask to turn it on and send nothing, and
 * the group could never be switched off from its heading.
 */
export function mcpGroupSwitchChecked(servers: readonly McpSwitchable[]): boolean {
  return servers.some((server) => server.enabled && mcpServerSwitchable(server))
    && servers.every((server) => server.enabled || !mcpServerCanTurnOn(server));
}
