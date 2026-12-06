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
  /** The entries from the root to the current leaf. */
  getBranch(): readonly unknown[];
  /** The messages the model reads at the current leaf (compactions and context edits applied). */
  buildSessionContext(): { messages: readonly unknown[]; model: { provider: string; modelId: string } | null };
}

/** A tool as pi lists it (`getAllTools`). */
export interface ToolInfoView {
  name: string;
  description: string;
  parameters?: unknown;
  promptGuidelines?: readonly string[];
  exposure: "direct" | "model-only" | "codemode" | "deferred" | "hidden";
  annotations?: { readOnlyHint?: boolean };
  /** Who registered it: pi's built-ins and built-in extensions read `source: "builtin"`. */
  sourceInfo?: { path: string; source: string; origin?: string };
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

/** pi-ai's model, as far as the bridge reads it. */
export interface ModelView {
  id: string;
  name: string;
  api: string;
  provider: string;
  reasoning: boolean;
  thinkingLevelMap?: Record<string, string | null>;
  input: readonly string[];
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextWindow: number;
  maxTokens: number;
}

/** pi-ai's AssistantMessageEventStream: async-iterable events, and the final message. */
export interface AssistantStreamView extends AsyncIterable<Record<string, unknown> & { type: string }> {
  result(): Promise<unknown>;
}

/** pi-ai's StreamFunction, as a provider registers it (`context` is pi-ai's normalized TranscriptContext). */
export type StreamSimpleView = (model: ModelView, context: { messages: unknown[] }, options?: Record<string, unknown> & { signal?: AbortSignal }) => AssistantStreamView;

/** pi's ProviderConfigInput (legacy form), as far as the bridge sets it. */
export interface ProviderConfigView {
  api: string;
  apiKey: string;
  baseUrl: string;
  models: (Omit<ModelView, "provider"> & { api: string })[];
  streamSimple: StreamSimpleView;
}

export interface ModelRegistryView {
  find(provider: string, modelId: string): ModelView | undefined;
  /** Streams through the configured provider with its credential, resolved inside pi. */
  streamSimple(model: ModelView, context: { messages: unknown[] }, options?: Record<string, unknown> & { signal?: AbortSignal }): AssistantStreamView;
  getAll(): readonly { provider: string }[];
  getModelsOfType(type: string): readonly { provider: string }[];
  getRegisteredProviderIds(): readonly string[];
  getProvider(id: string): ProviderView | undefined;
  getProviderAuthStatus(id: string): { configured: boolean; source?: string };
  getProviderAuth(id: string): Promise<ProviderAuthResult | undefined>;
  getProviderDisplayName(id: string): string;
  /** Reads models.json again; with `allowNetwork`, fetches the remote catalogs (all, or `providers`) first. */
  refresh(options?: { allowNetwork?: boolean; force?: boolean; providers?: readonly string[]; signal?: AbortSignal }): Promise<{ aborted: boolean; errors: ReadonlyMap<string, Error> }>;
  getRegisteredNativeProvider?(id: string): unknown;
  getRegisteredProviderConfig?(id: string): unknown;
}

/** pi's dialog options, as far as the bridge sets them. */
export interface DialogOptions {
  signal?: AbortSignal;
  blockedKind?: "permission" | "question" | "auth";
}

export interface ExtensionUi {
  select(title: string, options: string[], opts?: DialogOptions): Promise<string | undefined>;
  confirm(title: string, message: string, opts?: DialogOptions): Promise<boolean>;
  notify(message: string, type?: "info" | "warning" | "error"): void;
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
  /** No run is going (nothing streams, nothing waits to be sent). */
  isIdle(): boolean;
  /** Steering or follow-up messages wait in pi's queue. */
  hasPendingMessages(): boolean;
  sessionManager: SessionManagerView;
  modelRegistry: ModelRegistryView;
  /** The session's model; pi's placeholder ("unknown") when it found none. */
  model: ModelView | undefined;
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
  /** Usage the session's own messages do not carry (a subagent's run); counted, never sent to the model. */
  appendUsage(record: { kind: string; provider: string; model: string; usage: unknown; note?: string }): void;
  /** A user message that starts a run; never read as a command or a prompt template. */
  sendUserMessage(content: string, options?: { deliverAs?: "steer" | "followUp" }): void;
  sendMessage(
    message: { customType: string; content: string; display: boolean; details?: unknown },
    options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
  ): unknown;
  registerTool(tool: ToolDefinitionView): void;
  /** Registers or replaces a provider; after the initial load it takes effect at once. */
  registerProvider(name: string, config: ProviderConfigView): void;
  setSessionName(name: string): void;
  /** Rejects when the provider has no credential. */
  setModel(model: ModelView): Promise<boolean>;
  setThinkingLevel(level: string): void;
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
  /** `session_tree`: after navigate_tree moved the leaf (and pi restored the branch's recorded tools); `agent_settled`: after a run fully settled. */
  on(event: "session_tree" | "agent_settled", handler: (event: unknown, ctx: ExtensionContext) => void): void;
  on(event: "before_agent_start", handler: (event: BeforeAgentStartEvent, ctx: ExtensionContext) => { systemPrompt: string } | undefined): void;
  /** `!` and `!!` commands; returning operations runs the command through them, a result replaces it. */
  on(event: "user_bash", handler: () => unknown): void;
  /** `terminate`: pi ends the run after a batch whose every call was refused so. */
  on(event: "tool_call", handler: (event: ToolCallEvent, ctx: ExtensionContext) => Promise<{ block: true; reason: string; terminate?: true } | undefined>): void;
  /** After each turn (the assistant message and its tool results). */
  on(event: "turn_end", handler: (event: { message?: { stopReason?: unknown }; toolResults?: readonly unknown[] }, ctx: ExtensionContext) => void): void;
}
