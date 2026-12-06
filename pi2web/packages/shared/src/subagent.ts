// Subagents (Pi Web's built-in subagents): a child session started for the
// parent's `Agent` tool call. Its own file says what it is: the metadata entry
// with the resources it runs with (`resourceSnapshot`), then status and result
// entries. Shared by the server, which starts and reopens children, and the
// session list, which links them to their parent.

export const SUBAGENT_META_TYPE = "pi-web:subagent";
export const SUBAGENT_STATUS_TYPE = "pi-web:subagent-status";
export const SUBAGENT_RESULT_TYPE = "pi-web:subagent-result";
/** A background run's report, delivered to the parent as a custom message. */
export const SUBAGENT_NOTIFICATION_TYPE = "pi-web:subagent-notification";
export const SUBAGENT_CONTROL_TOOL_NAMES: readonly string[] = ["Agent", "get_subagent_result", "steer_subagent"];
/** The tools pi builds in that a profile may name. */
export const SUBAGENT_BUILTIN_TOOLS: readonly string[] = ["read", "bash", "edit", "write", "grep", "find", "ls", "powershell"];

/** What a child runs with, written once when it is created (Pi Web's format, so either app reopens it alike). */
export interface SubagentResourceSnapshot {
  version: 1;
  appendSystemPrompt: string[];
  tools: string[];
  loadSkills: boolean;
  loadExtensions: boolean;
  mcp?: true;
  /** Extensions load without `ext:` selectors: every tool they register is admitted. */
  allExtensionTools?: true;
  exactSystemPrompt?: string;
}

/** The pi arguments and prompt texts a snapshot gives a child, every time it starts. */
export interface SubagentLaunch {
  args: string[];
  /** Variables for this pi only (the bridge's MCP servers); never secrets. */
  env?: Record<string, string>;
  /** Texts pi reads from files (`--system-prompt` / `--append-system-prompt`), so none is read as a path. */
  systemPrompt?: string;
  appendSystemPrompt: string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

/** A snapshot as written; undefined when it is damaged (never widened to the full tool set). */
export function parseSubagentSnapshot(value: unknown): SubagentResourceSnapshot | undefined {
  if (!isRecord(value) || value.version !== 1 || !isStringList(value.appendSystemPrompt) || !isStringList(value.tools)) return undefined;
  if (value.exactSystemPrompt !== undefined && typeof value.exactSystemPrompt !== "string") return undefined;
  const loadExtensions = value.loadExtensions === true;
  // Pi Web admitted extension tools by name, and `codemode`; Pi2Web runs only the built-ins a profile names.
  const tools = [...new Set(value.tools.filter((name) => SUBAGENT_BUILTIN_TOOLS.includes(name)))];
  return {
    version: 1,
    appendSystemPrompt: [...value.appendSystemPrompt],
    tools,
    loadSkills: value.loadSkills === true,
    loadExtensions,
    ...(value.mcp === true ? { mcp: true as const } : {}),
    ...(loadExtensions && value.allExtensionTools === true ? { allExtensionTools: true as const } : {}),
    ...(typeof value.exactSystemPrompt === "string" ? { exactSystemPrompt: value.exactSystemPrompt } : {}),
  };
}

/** Whether the settings leave pi's built-in MCP and tool search on (`extensions`: `-builtin:mcp`); unknown counts as on. */
export interface SubagentBuiltins {
  mcp: boolean;
  toolSearch: boolean;
}

/**
 * pi's options for a child. An allow-list (`--tools`) is fixed when pi starts, so a child whose
 * extensions all count gets its built-ins added to none instead (`--no-builtin-tools`, `+name`),
 * and the subagent tools are always excluded: a child starts no children. A child with MCP needs
 * `tool_search` and `mcp__*` in its allow-list, or no MCP tool is reachable; without extensions it
 * loads the built-in MCP and tool search explicitly (`--no-extensions` turns them off too), but only
 * when the settings leave them on: an explicit `-e builtin:mcp` would override the user's `-builtin:mcp`.
 */
export function subagentLaunch(snapshot: SubagentResourceSnapshot, builtins: SubagentBuiltins = { mcp: true, toolSearch: true }): SubagentLaunch {
  const args: string[] = [];
  const mcp = snapshot.mcp === true && (snapshot.loadExtensions || builtins.mcp);
  const mcpTools = mcp ? [...(builtins.toolSearch ? ["tool_search"] : []), "mcp__*"] : [];
  if (snapshot.allExtensionTools) {
    args.push("--no-builtin-tools");
    if (snapshot.tools.length > 0) args.push("--tools", snapshot.tools.map((name) => `+${name}`).join(","));
  } else if (snapshot.tools.length + mcpTools.length > 0) args.push("--tools", [...snapshot.tools, ...mcpTools].join(","));
  else args.push("--no-tools");
  args.push("--exclude-tools", SUBAGENT_CONTROL_TOOL_NAMES.join(","));
  if (!snapshot.loadSkills) args.push("--no-skills");
  if (!snapshot.loadExtensions) {
    args.push("--no-extensions");
    if (mcp) args.push("-e", "builtin:mcp", ...(builtins.toolSearch ? ["-e", "builtin:tool-search"] : []));
  }
  if (!mcp) args.push("--no-mcp");
  return {
    args,
    ...(snapshot.exactSystemPrompt !== undefined ? { systemPrompt: snapshot.exactSystemPrompt } : {}),
    // An exact prompt takes an empty append too, so pi adds no APPEND_SYSTEM.md it finds.
    appendSystemPrompt: snapshot.exactSystemPrompt !== undefined ? [""] : snapshot.appendSystemPrompt.filter((text) => text.trim()),
  };
}
