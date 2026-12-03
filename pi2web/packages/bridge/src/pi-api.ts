// The part of pi's public extension API the bridge uses (pi's
// docs/extensions.md). Declared here instead of importing pi's types: Pi2Web
// does not depend on a pi package, it runs the pi installed on the system.
// The integration tests check these against the real pi.

export interface SessionManagerView {
  getSessionId(): string;
  getSessionFile(): string | undefined;
}

export interface ExtensionContext {
  readonly cwd: string;
  readonly sessionManager: SessionManagerView;
  getSystemPrompt(): string;
}

export interface SessionStartEvent {
  reason: string;
}

export interface SessionShutdownEvent {
  reason: string;
}

export interface ExtensionApi {
  on(event: "session_start", handler: (event: SessionStartEvent, ctx: ExtensionContext) => unknown): void;
  on(event: "session_shutdown", handler: (event: SessionShutdownEvent, ctx: ExtensionContext) => unknown): void;
}
