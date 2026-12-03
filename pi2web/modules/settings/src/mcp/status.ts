// The last known connection state of an `mcp.json` entry: what a Test or the
// connection after a sign-in found (Pi Web's lib/mcp-status.ts). Pi2Web runs
// no MCP host of its own, and pi's extension API does not tell the bridge how a
// session's servers are connected, so sessions report nothing here. A status belongs to the entry as the file held it (`configKey`), so
// an edited entry shows none. In memory, at most 500 records.
import type { McpScope, McpServerInfo, McpServerStatus } from "@pi2web/shared/mcp-api-types";

export const MCP_STATUS_MAX_RECORDS = 500;

export interface McpStatusEntry {
  scope: McpScope;
  sourcePath: string;
  name: string;
}

const records = new Map<string, Map<string, McpServerStatus>>();
const keyOf = (entry: McpStatusEntry) => `${entry.scope}\0${entry.sourcePath}\0${entry.name}`;

export function recordMcpStatus(entry: McpStatusEntry, configKey: string, status: McpServerStatus): void {
  const key = keyOf(entry);
  const held = records.get(key) ?? new Map<string, McpServerStatus>();
  // Written again goes last, so eviction drops what was written longest ago.
  records.delete(key);
  held.delete(configKey);
  held.set(configKey, status);
  records.set(key, held);
  let count = [...records.values()].reduce((n, m) => n + m.size, 0);
  for (const [oldestKey, oldest] of records) {
    if (count <= MCP_STATUS_MAX_RECORDS) break;
    for (const configKeyOld of oldest.keys()) {
      if (count <= MCP_STATUS_MAX_RECORDS) break;
      oldest.delete(configKeyOld);
      count--;
    }
    if (oldest.size === 0) records.delete(oldestKey);
  }
}

/** The servers with their status; statuses of names a fully listed file no longer defines are dropped. */
export function withMcpStatuses(servers: McpServerInfo[], listedFiles: readonly { scope: McpScope; path: string }[]): McpServerInfo[] {
  const listed = new Set(servers.map(keyOf));
  const read = new Set(listedFiles.map((f) => `${f.scope}\0${f.path}\0`));
  for (const key of [...records.keys()]) {
    if (read.has(key.slice(0, key.lastIndexOf("\0") + 1)) && !listed.has(key)) records.delete(key);
  }
  return servers.map((server) => {
    const status = records.get(keyOf(server))?.get(server.configKey);
    return status ? { ...server, status } : server;
  });
}

export function forgetMcpEntryStatuses(entry: McpStatusEntry): void {
  records.delete(keyOf(entry));
}
