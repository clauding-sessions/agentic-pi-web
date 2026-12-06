// A workflow agent's choice of MCP servers (T9.3/4), held fail closed: the
// server starts its pi with `--no-mcp`, so pi's built-in MCP connects
// nothing, and the bridge loads pi's own MCP extension (`createMcpExtension`,
// an SDK export) with a configuration that holds only the chosen servers. A
// server not chosen is never started or connected, and its tools never exist.
// The configuration is pi's own (`loadMcpConfig`: global and trusted project
// files, overrides applied), read from pi's package because pi does not
// export the loader; if it cannot be read, no server connects.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionApi } from "./pi-api.ts";

/** What the bridge takes from pi's SDK (`@earendil-works/pi-coding-agent`, as pi resolves it for its extensions). */
export interface PiMcpSdk {
  VERSION: string;
  getPackageDir(): string;
  getAgentDir(): string;
  createMcpExtension(options: { loadConfig: (ctx: McpLoadContext) => LoadedMcpConfig }): (pi: ExtensionApi) => void | Promise<void>;
}

export interface McpLoadContext {
  cwd: string;
  isProjectTrusted(): boolean;
}

export interface LoadedMcpConfig {
  servers: { name: string }[];
  autoEnableCodemode?: boolean;
  errors: string[];
  projectConfig?: string;
}

type LoadMcpConfig = (options: { agentDir: string; cwd: string; projectTrusted: boolean }) => LoadedMcpConfig;

/** pi's configuration with only the chosen servers; problems of the others are left out too. */
export function chosenConfig(loaded: LoadedMcpConfig, chosen: readonly string[]): LoadedMcpConfig {
  const allowed = new Set(chosen);
  const servers = loaded.servers.filter((server) => allowed.has(server.name));
  const missing = chosen.filter((name) => !servers.some((server) => server.name === name));
  return {
    ...loaded,
    servers,
    errors: [...loaded.errors.filter((error) => chosen.some((name) => error.includes(name))), ...missing.map((name) => `MCP server "${name}" is not configured`)],
  };
}

/** Loads pi's MCP extension limited to `chosen`; with nothing chosen, nothing loads. */
export async function loadChosenMcp(pi: ExtensionApi, chosen: readonly string[], sdk?: PiMcpSdk): Promise<void> {
  if (chosen.length === 0) return;
  const piSdk = sdk ?? ((await import("@earendil-works/pi-coding-agent")) as unknown as PiMcpSdk);
  let load: LoadMcpConfig | undefined;
  try {
    const module = (await import(pathToFileURL(join(piSdk.getPackageDir(), "dist", "extensions", "mcp", "config.js")).href)) as { loadMcpConfig?: unknown };
    if (typeof module.loadMcpConfig === "function") load = module.loadMcpConfig as LoadMcpConfig;
  } catch {
    // Not where pi 1.8 keeps it: no server connects (below).
  }
  const extension = piSdk.createMcpExtension({
    loadConfig: (ctx) =>
      load
        ? chosenConfig(load({ agentDir: piSdk.getAgentDir(), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted() }), chosen)
        : { servers: [], errors: [`Pi2Web cannot read pi ${piSdk.VERSION}'s MCP configuration; no MCP server is connected`] },
  });
  await extension(pi);
}
