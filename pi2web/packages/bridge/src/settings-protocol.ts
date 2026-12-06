// The bridge requests Settings asks of the control process (T14.5): what pi's
// resolver loads in a folder (resources.ts), its skills, and one MCP server
// connected once (mcp-test.ts). Named in TO_BRIDGE (protocol.ts).

/** A folder, and whether pi trusts it (an untrusted project's settings and resources are not read). */
export interface ResourcesRequest {
  cwd: string;
  trusted: boolean;
}

/** One resource as pi's resolver found it; `source` is a package's settings entry, `local`, `auto` or `builtin`. */
export interface ResolvedResourceView {
  type: "extensions" | "skills" | "prompts" | "themes";
  path: string;
  enabled: boolean;
  source: string;
  scope: "user" | "project" | "temporary";
  origin: "package" | "top-level";
  baseDir?: string;
}

export interface ResourcesAnswer {
  resources: ResolvedResourceView[];
  /** The settings' packages, project ones first; `installedPath` only for an installed one. */
  packages: { source: string; scope: "user" | "project"; filtered: boolean; installedPath?: string }[];
  /** Configured package sources that are not installed (or whose local path is gone): skipped, never installed here. */
  missing: string[];
}

export interface SkillsAnswer {
  skills: { name: string; description: string; filePath: string; baseDir: string; disableModelInvocation: boolean; sourceInfo: { source?: string; scope?: string } }[];
  /** pi's own diagnostics of the skill files (an invalid name, a collision …). */
  diagnostics: { type: "warning" | "error" | "collision"; message: string; path?: string; collision?: Record<string, string> }[];
  missing: string[];
}

/** One MCP server entry to connect once (an override already merged), in the folder a session would run it in. */
export interface McpTestRequest {
  name: string;
  config: Record<string, unknown>;
  cwd: string;
  timeoutMs: number;
}

export interface McpTestAnswer {
  state: "connected" | "needs-auth" | "failed";
  /** pi's error; a stdio server's stderr tail follows its first line. */
  error?: string;
  timedOut?: true;
  tools: { name: string; description?: string; readOnly: boolean }[];
  resources?: true;
}
