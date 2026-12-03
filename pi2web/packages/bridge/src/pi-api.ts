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

export interface ExtensionContext {
  cwd: string;
  sessionManager: SessionManagerView;
  modelRegistry: ModelRegistryView;
  getSystemPrompt(): string;
}

/** The context pi gives a command's handler: session control only safe in a command the user started. */
export interface ExtensionCommandContext extends ExtensionContext {
  navigateTree(targetId: string, options?: { summarize?: boolean }): Promise<{ cancelled: boolean }>;
}

export interface ExtensionApi {
  appendEntry(customType: string, data?: unknown): void;
  sendMessage(message: { customType: string; content: string; display: boolean }, options?: { triggerTurn?: boolean }): unknown;
  setSessionName(name: string): void;
  getActiveTools(): string[];
  /** Every command with the name it is invoked by (clashing names get a suffix). */
  getCommands(): readonly { name: string }[];
  registerCommand(name: string, options: { description?: string; handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }): void;
  on(event: "session_start", handler: (event: SessionStartEvent, ctx: ExtensionContext) => unknown): void;
  on(event: "session_shutdown", handler: (event: unknown, ctx: ExtensionContext) => unknown): void;
}
