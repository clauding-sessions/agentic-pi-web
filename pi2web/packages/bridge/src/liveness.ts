// Pi Web's session liveness registry (ported from lib/session-liveness.ts):
// an extension registers work that keeps its session alive past the idle
// stop (a background job, a subagent). The contract lives on globalThis
// under a well-known key, so an extension written for Pi Web works
// unchanged: in Pi2Web the registry lives in pi's process, where extensions
// run, and the bridge answers the server's `liveness` question from it.

export const SESSION_LIVENESS_REGISTRY_KEY = "@agegr/pi-web/session-liveness/v1";
const PROTOCOL_VERSION = 1;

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

export interface SessionLivenessRegistry {
  version: typeof PROTOCOL_VERSION;
  register(provider: SessionLivenessProvider): () => void;
  hasActiveProvider(session: SessionIdentity): boolean;
  /** For a debug view; a registry made by older code may lack it. */
  list?(): SessionLivenessProvider[];
}

function assertNonEmptyString(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) throw new Error(`Session liveness provider ${field} must be a non-empty string`);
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
      return () => void providers.delete(token);
    },
    hasActiveProvider(session) {
      const identities = new Set([session.sessionId, session.sessionFile].filter((v): v is string => Boolean(v)));
      for (const provider of providers.values()) {
        if (!identities.has(provider.sessionId) && (!provider.sessionFile || !identities.has(provider.sessionFile))) continue;
        try {
          const active = provider.isActive();
          if (typeof active !== "boolean") throw new Error("isActive() must return a boolean");
          if (active) return true;
        } catch (error) {
          // A provider that cannot answer keeps its session: stopping it could lose work.
          console.error(`[pi2web] Session liveness provider '${provider.name}' failed; preserving the session:`, error);
          return true;
        }
      }
      return false;
    },
    list: () => [...providers.values()],
  };
}

function isCompatibleRegistry(value: unknown): value is SessionLivenessRegistry {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<SessionLivenessRegistry>;
  return candidate.version === PROTOCOL_VERSION && typeof candidate.register === "function" && typeof candidate.hasActiveProvider === "function";
}

/** The process's registry: the one an extension made already, or a new one. */
export function sessionLivenessRegistry(): SessionLivenessRegistry {
  const store = globalThis as Record<PropertyKey, unknown>;
  const key = Symbol.for(SESSION_LIVENESS_REGISTRY_KEY);
  const existing = store[key];
  if (isCompatibleRegistry(existing)) return existing;
  const registry = createRegistry();
  store[key] = registry;
  return registry;
}
