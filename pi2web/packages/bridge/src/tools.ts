// Tool presets inside pi (T7.4, Pi Web's tool selection): the composer's
// Read-only, Default, Full and Chat-only pin a session's built-in tools. The
// pin is a custom entry in the session (tool-selection.ts); at every start the
// bridge reads it and applies it over the coding tools only, so what an
// extension, `tool_search` or `+codemode` activated stays. A Chat-only session
// (an empty pin) is started by the server without tools, extensions, skills or
// templates; here its runs get the context files alone as their system prompt.
// A read-only pin, or a subagent whose profile tools are read-only, runs no MCP
// tool its server does not mark `readOnlyHint` (Pi Web's read-only MCP policy).
import { BridgeError } from "./channel.ts";
import type { BeforeAgentStartEvent, ExtensionApi } from "./pi-api.ts";
import { CLEARED, isReadOnlySelection, latestToolSelection, parseToolSelection, PRESET_TOOLS, TOOL_SELECTION_TYPE } from "./tool-selection.ts";

/** Every built-in pi has; a pin replaces these and keeps every other active tool. */
const BUILTIN_TOOLS: readonly string[] = [...PRESET_TOOLS, "powershell"];
/** pi's `defaultTools` when the setting is not there. */
const PI_DEFAULT_TOOLS: readonly string[] = ["read", "bash", "edit", "write"];
/** Entries whose resource snapshot names the session's built-in tools: a subagent's, a workflow agent's. */
const SNAPSHOT_META_TYPES: readonly string[] = ["pi-web:subagent", "pi-web:workflow-run"];

export interface ToolEntryView {
  name: string;
  description: string;
  active: boolean;
  parameters?: unknown;
  promptGuidelines?: string[];
}

/** The built-ins pi's `defaultTools` starts sessions with: plain names replace pi's defaults, `+name`/`-name` change them in order. */
export function resolveDefaultTools(setting: unknown): string[] {
  if (!Array.isArray(setting)) return [...PI_DEFAULT_TOOLS];
  const entries = setting.filter((entry): entry is string => typeof entry === "string");
  const plain = entries.filter((entry) => !entry.startsWith("+") && !entry.startsWith("-"));
  let selection = entries.length === 0 ? [] : plain.length > 0 ? plain : [...PI_DEFAULT_TOOLS];
  for (const entry of entries) {
    if (entry.startsWith("+") && !selection.includes(entry.slice(1))) selection.push(entry.slice(1));
    else if (entry.startsWith("-")) selection = selection.filter((name) => name !== entry.slice(1));
  }
  return selection.filter((name) => BUILTIN_TOOLS.includes(name));
}

/** A subagent's or workflow agent's tools from its metadata entry, for the MCP policy; undefined without a snapshot. */
function subagentTools(entries: readonly unknown[]): string[] | undefined {
  for (const entry of entries) {
    const e = entry as { type?: unknown; customType?: unknown; data?: { resourceSnapshot?: { tools?: unknown } } } | undefined;
    if (e?.type !== "custom" || typeof e.customType !== "string" || !SNAPSHOT_META_TYPES.includes(e.customType)) continue;
    const snapshot = e.data?.resourceSnapshot;
    if (snapshot === undefined) return undefined;
    const tools = snapshot.tools;
    return Array.isArray(tools) ? tools.filter((name): name is string => typeof name === "string" && BUILTIN_TOOLS.includes(name)) : [];
  }
  return undefined;
}

export class ToolPresets {
  private readonly pi: ExtensionApi;
  private pin: string[] | undefined;
  private childTools: string[] | undefined;

  constructor(pi: ExtensionApi) {
    this.pi = pi;
  }

  /** At every session start: the pin and a child's tools from the session's entries; a pin is applied over the coding tools. */
  load(entries: readonly unknown[]): void {
    this.pin = latestToolSelection(entries);
    this.childTools = subagentTools(entries);
    this.reapply();
  }

  /** After pi restored a branch's recorded tools (navigate_tree): the pin again over the coding tools. */
  reapply(): void {
    if (this.pin && this.pin.length > 0) this.apply(this.pin);
  }

  list(): ToolEntryView[] {
    const active = new Set(this.pi.getActiveTools());
    return this.pi
      .getAllTools()
      .filter((tool) => tool.exposure !== "hidden")
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        active: active.has(tool.name),
        ...(tool.parameters !== undefined ? { parameters: tool.parameters } : {}),
        ...(tool.promptGuidelines ? { promptGuidelines: [...tool.promptGuidelines] } : {}),
      }));
  }

  /** `{ toolNames }` pins the built-ins, none clears the pin; recorded in the session, applied now. */
  set(params: unknown): Record<string, never> {
    const toolNames = (params as { toolNames?: unknown } | undefined)?.toolNames;
    const selection = toolNames === undefined ? CLEARED : parseToolSelection({ version: 1, tools: toolNames });
    if (selection === undefined) throw new BridgeError("bad_request", "toolNames must name only built-in tools.");
    this.pi.appendEntry(TOOL_SELECTION_TYPE, selection === CLEARED ? { version: 1, cleared: true } : { version: 1, tools: selection });
    this.pin = selection === CLEARED ? undefined : selection;
    this.apply(this.pin ?? resolveDefaultTools(this.pi.getSettings().defaultTools));
    return {};
  }

  /** Whether the session is pinned to Chat only (the server started pi without extensions). */
  get chatOnly(): boolean {
    return this.pin?.length === 0;
  }

  /** A Chat-only run's prompt: the context files pi found, in its order, and nothing else. */
  systemPrompt(event: BeforeAgentStartEvent): { systemPrompt: string } | undefined {
    if (this.pin === undefined || this.pin.length > 0) return undefined;
    return { systemPrompt: event.systemPromptOptions.contextFiles.map((file) => file.content).join("\n\n") };
  }

  /** Why an MCP call may not run under a read-only selection; undefined when it may. */
  mcpBlock(toolName: string): string | undefined {
    if (!toolName.startsWith("mcp__")) return undefined;
    const tools = this.pin ?? this.childTools;
    if (!isReadOnlySelection(tools)) return undefined;
    if (this.pi.getAllTools().find((tool) => tool.name === toolName)?.annotations?.readOnlyHint === true) return undefined;
    return this.pin
      ? `This session uses a read-only tool selection, and the MCP server does not mark "${toolName}" as read-only (readOnlyHint), so the call was blocked. Switch the session to a preset that allows changes to use it.`
      : `This agent's profile gives it read-only tools, and the MCP server does not mark "${toolName}" as read-only (readOnlyHint), so the call was blocked.`;
  }

  private apply(builtins: readonly string[]): void {
    const kept = this.pi.getActiveTools().filter((name) => !BUILTIN_TOOLS.includes(name));
    this.pi.setActiveTools([...kept, ...builtins]);
  }
}
