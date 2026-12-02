// pi's `mcpServers` entry shape (pi docs/mcp.md), for the browser and the server.

export type McpExposure = "codemode" | "deferred" | "direct" | "hidden";

interface McpServerConfigBase {
  description?: string;
  enabled?: boolean;
  /** Per-request timeout in seconds. */
  timeout?: number;
  exposure?: McpExposure;
  toolExposure?: Record<string, McpExposure>;
}

export interface McpStdioServerConfig extends McpServerConfigBase {
  type?: "stdio";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface McpOAuthConfig {
  clientId?: string;
  clientSecret?: string;
  callbackPort?: number;
  callbackUrl?: string;
  scope?: string;
  clientName?: string;
  clientRegistration?: "auto" | "dcr" | "cimd";
  authServerMetadataUrl?: string;
}

export interface McpHttpServerConfig extends McpServerConfigBase {
  type?: "http";
  url: string;
  headers?: Record<string, string>;
  oauth?: McpOAuthConfig;
  auth?: { provider: string };
}

export type McpServerConfig = McpStdioServerConfig | McpHttpServerConfig;
