// The part of pi's public extension API the bridge uses (pi's docs/extensions.md),
// written out instead of importing pi's types: Pi2Web does not depend on the
// pi package. The integration test runs the bridge in the real pi.

export interface SessionManagerView {
  getSessionId(): string;
  getSessionFile(): string | undefined;
}

/** `ctx` of an event handler. pi makes it stale after a reload or session replacement. */
export interface ExtensionContext {
  readonly mode: string;
  readonly sessionManager: SessionManagerView;
  getSystemPrompt(): string;
}

export interface SessionStartEvent {
  reason: string;
}

export interface ExtensionApi {
  on(event: "session_start", handler: (event: SessionStartEvent, ctx: ExtensionContext) => unknown): void;
  on(event: "session_shutdown", handler: (event: unknown, ctx: ExtensionContext) => unknown): void;
}
