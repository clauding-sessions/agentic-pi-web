// The part of pi's public extension API the bridge uses (pi's
// docs/extensions.md). Declared here instead of importing pi's types: Pi2Web
// does not depend on a pi package, it runs the pi on the system.

export interface SessionStartEvent {
  type: "session_start";
  reason: string;
}

export interface SessionManagerView {
  getSessionId(): string;
  getSessionFile(): string | undefined;
  getSessionDir(): string;
  /** Every entry of the session, in file order. */
  getEntries(): readonly unknown[];
}

/** A tool as pi lists it (`getAllTools`). */
export interface ToolInfoView {
  name: string;
  description: string;
  parameters?: unknown;
  promptGuidelines?: readonly string[];
  exposure: "direct" | "model-only" | "codemode" | "deferred" | "hidden";
  annotations?: { readOnlyHint?: boolean };
}

/** Fired before a run starts; returning `systemPrompt` replaces the run's whole system prompt. */
export interface BeforeAgentStartEvent {
  type: "before_agent_start";
  systemPromptOptions: { contextFiles: readonly { path: string; content: string }[] };
}

export interface ProviderView {
  id: string;
  name: string;
  baseUrl?: string;
  auth: { apiKey?: { name?: string; login?: unknown }; oauth?: { name?: string } };
  getModels(): readonly { baseUrl?: string }[];
}

/** pi-ai's AuthResult: what a request to the provider carries. */
export interface ProviderAuthResult {
  auth: { apiKey?: string; headers?: Record<string, string | null>; baseUrl?: string };
}

export interface ModelRegistryView {
  getAll(): readonly { provider: string }[];
  getModelsOfType(type: string): readonly { provider: string }[];
  getRegisteredProviderIds(): readonly string[];
  getProvider(id: string): ProviderView | undefined;
  getProviderAuthStatus(id: string): { configured: boolean; source?: string };
  getProviderAuth(id: string): Promise<ProviderAuthResult | undefined>;
}

/** pi's dialog options, as far as the bridge sets them. */
export interface DialogOptions {
  signal?: AbortSignal;
  blockedKind?: "permission" | "question" | "auth";
}

export interface ExtensionUi {
  select(title: string, options: string[], opts?: DialogOptions): Promise<string | undefined>;
  confirm(title: string, message: string, opts?: DialogOptions): Promise<boolean>;
}

/** Fired before a tool runs; a nested call (a codemode script's) carries `parentToolCallId`. */
export interface ToolCallEvent {
  type: "tool_call";
  toolCallId: string;
  parentToolCallId?: string;
  toolName: string;
  input: unknown;
}

export interface ExtensionContext {
  cwd: string;
  hasUI: boolean;
  ui: ExtensionUi;
  /** The run's abort signal; undefined while the agent is not streaming. */
  signal: AbortSignal | undefined;
  sessionManager: SessionManagerView;
  modelRegistry: ModelRegistryView;
  getSystemPrompt(): string;
}

/** The context pi gives a command's handler: session control only safe in a command the user started. */
export interface ExtensionCommandContext extends ExtensionContext {
  navigateTree(targetId: string, options?: { summarize?: boolean }): Promise<{ cancelled: boolean }>;
}

/** A tool's result (pi-agent-core's AgentToolResult). */
export interface ToolResult {
  content: { type: "text"; text: string }[];
  details: unknown;
  isError?: boolean;
}

/** pi's ToolDefinition, as far as the bridge sets it; `parameters` is plain JSON Schema. */
export interface ToolDefinitionView {
  name: string;
  label: string;
  description: string;
  promptSnippet?: string;
  promptGuidelines?: string[];
  exposure?: "direct" | "model-only";
  executionMode?: "sequential" | "parallel";
  parameters: Record<string, unknown>;
  execute(toolCallId: string, params: unknown, signal: AbortSignal | undefined, onUpdate?: unknown, ctx?: ExtensionContext): Promise<ToolResult>;
}

export interface ExtensionApi {
  appendEntry(customType: string, data?: unknown): void;
  sendMessage(
    message: { customType: string; content: string; display: boolean; details?: unknown },
    options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
  ): unknown;
  registerTool(tool: ToolDefinitionView): void;
  setSessionName(name: string): void;
  getActiveTools(): string[];
  getAllTools(): ToolInfoView[];
  /** Unknown and hidden tools are ignored. */
  setActiveTools(toolNames: string[]): void;
  getSettings(): { defaultTools?: unknown; shellPath?: unknown; shellCommandPrefix?: unknown };
  /** Every command with the name it is invoked by (clashing names get a suffix). */
  getCommands(): readonly { name: string }[];
  registerCommand(name: string, options: { description?: string; handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }): void;
  on(event: "session_start", handler: (event: SessionStartEvent, ctx: ExtensionContext) => unknown): void;
  on(event: "session_shutdown", handler: (event: unknown, ctx: ExtensionContext) => unknown): void;
  /** After navigate_tree moved the leaf (and pi restored the branch's recorded tools). */
  on(event: "session_tree", handler: () => void): void;
  on(event: "before_agent_start", handler: (event: BeforeAgentStartEvent, ctx: ExtensionContext) => { systemPrompt: string } | undefined): void;
  /** `!` and `!!` commands; returning operations runs the command through them, a result replaces it. */
  on(event: "user_bash", handler: () => unknown): void;
  on(event: "tool_call", handler: (event: ToolCallEvent, ctx: ExtensionContext) => Promise<{ block: true; reason: string } | undefined>): void;
}
