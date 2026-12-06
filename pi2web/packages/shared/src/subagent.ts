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
  /** The profile's `ext:` selectors: the child's bridge admits only these extension tools (T7.3/4). */
  extensionTools?: string[];
  /** `disallowed_tools`' `ext:` selectors, taken away from what `extensionTools` grant. */
  disallowedExtensionTools?: string[];
  /** pi's Code mode tool (`builtin:codemode`) for the child. */
  codemode?: true;
  /** A `skills:` list: these skills' texts go into the prompt instead of pi's catalog (names, never paths). */
  skills?: string[];
  /** An `extensions:` list: only these extensions load, found by name through pi's resolver. */
  extensions?: string[];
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
const MAX_SELECTORS = 100;
/** A `skills:` / `extensions:` list of names; undefined when absent, false when damaged. */
const nameList = (value: unknown): string[] | undefined | false => {
  if (value === undefined) return undefined;
  if (!isStringList(value) || value.length > MAX_SELECTORS || !value.every((n) => n.trim() !== "" && n.length <= 200)) return false;
  return [...value];
};
/** `ext:` selectors as written; anything else in the list makes it unreadable. */
const selectorList = (value: unknown): string[] | undefined | false => {
  if (value === undefined) return undefined;
  if (!isStringList(value) || value.length > MAX_SELECTORS || !value.every((s) => s.length <= 300 && s.toLowerCase().startsWith("ext:"))) return false;
  return [...value];
};

/** A snapshot as written; undefined when it is damaged (never widened to the full tool set). */
export function parseSubagentSnapshot(value: unknown): SubagentResourceSnapshot | undefined {
  if (!isRecord(value) || value.version !== 1 || !isStringList(value.appendSystemPrompt) || !isStringList(value.tools)) return undefined;
  if (value.exactSystemPrompt !== undefined && typeof value.exactSystemPrompt !== "string") return undefined;
  const loadExtensions = value.loadExtensions === true;
  const extensionTools = selectorList(value.extensionTools);
  const disallowedExtensionTools = selectorList(value.disallowedExtensionTools);
  const skills = nameList(value.skills);
  const extensions = nameList(value.extensions);
  if (extensionTools === false || disallowedExtensionTools === false || skills === false || extensions === false) return undefined;
  if (value.codemode !== undefined && typeof value.codemode !== "boolean") return undefined;
  const codemode = value.codemode === true;
  // Pi Web admitted extension tools by name too; Pi2Web runs the built-ins a profile names and `codemode`.
  const tools = [...new Set(value.tools.filter((name) => SUBAGENT_BUILTIN_TOOLS.includes(name) || (codemode && name === "codemode")))];
  return {
    version: 1,
    appendSystemPrompt: [...value.appendSystemPrompt],
    tools,
    loadSkills: value.loadSkills === true,
    loadExtensions,
    ...(value.mcp === true ? { mcp: true as const } : {}),
    ...(loadExtensions && value.allExtensionTools === true ? { allExtensionTools: true as const } : {}),
    ...(loadExtensions && extensionTools ? { extensionTools } : {}),
    ...(loadExtensions && extensionTools && disallowedExtensionTools ? { disallowedExtensionTools } : {}),
    ...(codemode ? { codemode: true as const } : {}),
    ...(value.loadSkills === true && skills ? { skills } : {}),
    ...(loadExtensions && extensions ? { extensions } : {}),
    ...(typeof value.exactSystemPrompt === "string" ? { exactSystemPrompt: value.exactSystemPrompt } : {}),
  };
}

/** Whether the settings leave pi's built-in MCP, tool search and Code mode on (`extensions`: `-builtin:mcp`). */
export interface SubagentBuiltins {
  mcp: boolean;
  toolSearch: boolean;
  codemode?: boolean;
}

/** What the server found for a child's lists before it starts (pi's resolver in the child's folder). */
export interface SubagentResolved {
  builtins: SubagentBuiltins;
  /** The files of the extensions an `extensions:` list names. */
  extensionPaths?: string[];
  /** The texts of the skills a `skills:` list names (or why one is missing). */
  skillsText?: string;
}

/** Finds a child's lists in its folder; the server answers through pi's resolver (src/subagent-resources.ts). */
export interface SubagentResolver {
  builtins(): Promise<SubagentBuiltins>;
  extensionPaths(names: readonly string[]): Promise<string[]>;
  skillsText(names: readonly string[]): Promise<string>;
}

/**
 * pi's options for a child. An allow-list (`--tools`) is fixed when pi starts, so a child whose
 * extensions all count gets its built-ins added to none instead (`--no-builtin-tools`, `+name`),
 * and the subagent tools are always excluded: a child starts no children. A child with MCP needs
 * `tool_search` and `mcp__*` in its allow-list, or no MCP tool is reachable; without extensions it
 * loads the built-in MCP and tool search explicitly (`--no-extensions` turns them off too), but only
 * when the settings leave them on: an explicit `-e builtin:mcp` would override the user's `-builtin:mcp`.
 * Code mode is a built-in extension too, and the same holds for it. An `extensions:` list loads only
 * the files the server found for its names; a `skills:` list puts those skills' texts into the
 * prompt instead of pi's catalog (Pi Web's named skills).
 */
export function subagentLaunch(snapshot: SubagentResourceSnapshot, resolved: SubagentResolved = { builtins: { mcp: true, toolSearch: true } }): SubagentLaunch {
  const { builtins } = resolved;
  const args: string[] = [];
  const namedSkills = snapshot.loadSkills && snapshot.skills !== undefined;
  const namedExtensions = snapshot.loadExtensions && snapshot.extensions !== undefined;
  // With all extensions loading, pi itself applies the user's `-builtin:mcp`; otherwise this does.
  const mcp = snapshot.mcp === true && ((snapshot.loadExtensions && !namedExtensions) || builtins.mcp);
  const codemode = snapshot.codemode === true && builtins.codemode !== false;
  const tools = snapshot.tools.filter((name) => name !== "codemode" || codemode);
  const mcpTools = mcp ? [...(builtins.toolSearch ? ["tool_search"] : []), "mcp__*"] : [];
  // With `ext:` selectors every extension tool starts admitted; the child's bridge narrows them (subagent-tools.ts).
  if (snapshot.allExtensionTools || snapshot.extensionTools) {
    args.push("--no-builtin-tools");
    if (tools.length > 0) args.push("--tools", tools.map((name) => `+${name}`).join(","));
  } else if (tools.length + mcpTools.length > 0) args.push("--tools", [...tools, ...mcpTools].join(","));
  else args.push("--no-tools");
  args.push("--exclude-tools", SUBAGENT_CONTROL_TOOL_NAMES.join(","));
  if (!snapshot.loadSkills || namedSkills) args.push("--no-skills");
  if (!snapshot.loadExtensions || namedExtensions) {
    args.push("--no-extensions");
    for (const path of namedExtensions ? (resolved.extensionPaths ?? []) : []) args.push("-e", path);
    if (mcp) args.push("-e", "builtin:mcp", ...(builtins.toolSearch ? ["-e", "builtin:tool-search"] : []));
    if (codemode) args.push("-e", "builtin:codemode");
  }
  if (!mcp) args.push("--no-mcp");
  const skillsText = namedSkills ? resolved.skillsText?.trim() : undefined;
  const exact = snapshot.exactSystemPrompt;
  return {
    args,
    ...(exact !== undefined ? { systemPrompt: skillsText ? `${exact}\n\n${skillsText}` : exact } : {}),
    // An exact prompt takes an empty append too, so pi adds no APPEND_SYSTEM.md it finds.
    appendSystemPrompt: exact !== undefined ? [""] : [...snapshot.appendSystemPrompt, ...(skillsText ? [skillsText] : [])].filter((text) => text.trim()),
  };
}
