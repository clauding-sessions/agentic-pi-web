// Pi Web's session liveness registry (lib/session-liveness.ts at fc5d14d),
// unchanged in contract: an extension with detached work registers a provider
// on a versioned global, and idle shutdown leaves the session running while
// one says it is active. In Pi Web the registry lived in the server; here it
// lives in pi's process, created by the bridge, and the server asks the
// bridge before an idle stop.
const PROTOCOL_VERSION = 1;
export const LIVENESS_REGISTRY_KEY = "@agegr/pi-web/session-liveness/v1";

export interface SessionLivenessProvider {
  name: string;
  sessionId: string;
  sessionFile?: string;
  isActive(): boolean;
}

export interface SessionIdentity {
  sessionId: string;
  sessionFile?: string;
}

interface SessionLivenessRegistry {
  version: typeof PROTOCOL_VERSION;
  register(provider: SessionLivenessProvider): () => void;
  hasActiveProvider(session: SessionIdentity): boolean;
}

function assertNonEmptyString(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Session liveness provider ${field} must be a non-empty string`);
  }
}

function validateProvider(provider: SessionLivenessProvider): void {
  if (!provider || typeof provider !== "object") throw new Error("Session liveness provider must be an object");
  assertNonEmptyString(provider.name, "name");
  assertNonEmptyString(provider.sessionId, "sessionId");
  if (provider.sessionFile !== undefined) assertNonEmptyString(provider.sessionFile, "sessionFile");
  if (typeof provider.isActive !== "function") throw new Error("Session liveness provider isActive must be a function");
}

function createRegistry(): SessionLivenessRegistry {
  const providers = new Map<symbol, SessionLivenessProvider>();
  return {
    version: PROTOCOL_VERSION,
    register(provider) {
      validateProvider(provider);
      const token = Symbol(provider.name);
      providers.set(token, provider);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        providers.delete(token);
      };
    },
    hasActiveProvider(session) {
      const identities = new Set([session.sessionId, session.sessionFile].filter((value): value is string => Boolean(value)));
      for (const provider of providers.values()) {
        if (!identities.has(provider.sessionId) && (!provider.sessionFile || !identities.has(provider.sessionFile))) continue;
        try {
          const active = provider.isActive();
          if (typeof active !== "boolean") throw new Error("isActive() must return a boolean");
          if (active) return true;
        } catch {
          // A failing provider keeps the session, as in Pi Web.
          return true;
        }
      }
      return false;
    },
  };
}

function isCompatibleRegistry(value: unknown): value is SessionLivenessRegistry {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<SessionLivenessRegistry>;
  return candidate.version === PROTOCOL_VERSION && typeof candidate.register === "function" && typeof candidate.hasActiveProvider === "function";
}

/** The process's registry; created once, kept across reloads (extensions are re-created, globals are not). */
export function livenessRegistry(): SessionLivenessRegistry {
  const store = globalThis as Record<PropertyKey, unknown>;
  const key = Symbol.for(LIVENESS_REGISTRY_KEY);
  const existing = store[key];
  if (isCompatibleRegistry(existing)) return existing;
  const registry = createRegistry();
  store[key] = registry;
  return registry;
}
