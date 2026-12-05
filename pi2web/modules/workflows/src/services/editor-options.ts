// What the editor's pickers and the builder's tools list alike: the project
// folders Pi2Web works in, the MCP servers in mcp.json, and a folder the
// client names checked against the file scope (Pi Web's lib/workflows/editor-helpers.ts).
import { join } from "node:path";
import type { FileScope } from "@pi2web/files";
import { TrustStore, readJsonObjectSync } from "@pi2web/pi-config";
import type { ServerContext } from "@pi2web/server";
import { SessionCatalog } from "@pi2web/session-files";

const MCP_FILE_BYTES = 1024 * 1024;

export interface EditorOptions {
  trust: TrustStore;
  /** A folder the client names, if the file scope allows it; else the home folder (profiles, skills). */
  folderOrHome(cwd: string | undefined): Promise<string>;
  /** Folders Pi2Web works in, newest session first: the projects a Pi Agent node can use. */
  projectOptions(): Promise<{ name: string; value: string; description: string }[]>;
  /** Server names in mcp.json, the global one and a trusted project's: the MCP sub-node's picker. */
  mcpServerNames(cwd: string | undefined): Promise<string[]>;
}

export function editorOptions(ctx: ServerContext, scope: FileScope): EditorOptions {
  const catalog = SessionCatalog.shared(ctx.config);
  const trust = new TrustStore(ctx.config.piAgentDir);

  const folderOrHome = async (cwd: string | undefined) => {
    const value = cwd?.trim();
    return value && value.startsWith("/") && (await scope.allows(value)) ? value : ctx.config.home;
  };

  const projectOptions = async () => {
    const latest = new Map<string, number>();
    for (const session of await catalog.list({ allowStale: true })) {
      const time = Date.parse(session.modified) || 0;
      for (const folder of [session.cwd, session.projectRoot]) {
        if (folder) latest.set(folder, Math.max(latest.get(folder) ?? 0, time));
      }
    }
    return [...latest.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .map(([folder]) => ({ name: folder.split(/[\\/]/).filter(Boolean).pop() ?? folder, value: folder, description: folder }));
  };

  const mcpServerNames = async (cwd: string | undefined) => {
    const files = [join(ctx.config.piAgentDir, "mcp.json")];
    if (cwd?.startsWith("/") && (await scope.allows(cwd))) {
      const trusted = await trust.status(cwd, ctx.config.home).then((status) => status.trusted, () => false);
      if (trusted) files.push(join(cwd, ".pi", "mcp.json"));
    }
    const names = new Set<string>();
    for (const file of files) {
      const servers = readJsonObjectSync(file, MCP_FILE_BYTES)?.mcpServers;
      if (servers && typeof servers === "object" && !Array.isArray(servers)) for (const name of Object.keys(servers)) names.add(name);
    }
    return [...names].sort();
  };

  return { trust, folderOrHome, projectOptions, mcpServerNames };
}
