// Global workflow settings and $vars (08-api.md §5–§6).

import type { DatabaseSync } from "node:sqlite";
import { parseJson, transaction } from "./index.ts";

export interface GlobalWorkflowSettings {
  timezone: string;
  publicUrl?: string;
  maxConcurrentExecutions: number;
  maxQueueLength: number;
  /** Seconds. */
  maxExecutionTimeout: number;
  pruneMaxAgeDays: number;
  pruneMaxCount: number;
  versionsMaxPerWorkflow: number;
  pruneAgentSessions: boolean;
  providerRateLimits: Record<string, { requestsPerMinute: number }>;
  showWorkflowSessionsInSidebar: boolean;
  /** pi processes of agent nodes at once, apart from the chats' limit; a start over it waits (T9.3/6). */
  maxAgentProcesses: number;
}

export function defaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export const DEFAULT_GLOBAL_SETTINGS: Readonly<GlobalWorkflowSettings> = Object.freeze({
  timezone: defaultTimezone(),
  maxConcurrentExecutions: 5,
  maxQueueLength: 1000,
  maxExecutionTimeout: 86_400,
  pruneMaxAgeDays: 14,
  pruneMaxCount: 10_000,
  versionsMaxPerWorkflow: 200,
  pruneAgentSessions: false,
  providerRateLimits: {},
  showWorkflowSessionsInSidebar: true,
  maxAgentProcesses: 5,
});

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) ? Math.min(Math.max(value, min), max) : fallback;
}

export function normalizeGlobalSettings(input: Partial<GlobalWorkflowSettings>, base: GlobalWorkflowSettings = DEFAULT_GLOBAL_SETTINGS): GlobalWorkflowSettings {
  let timezone = base.timezone;
  if (typeof input.timezone === "string") {
    try {
      new Intl.DateTimeFormat("en", { timeZone: input.timezone });
      timezone = input.timezone;
    } catch {
      // keep the previous zone
    }
  }
  const publicUrl = typeof input.publicUrl === "string"
    ? input.publicUrl.trim().replace(/\/+$/, "") || undefined
    : base.publicUrl;
  return {
    timezone,
    ...(publicUrl && /^https?:\/\//.test(publicUrl) ? { publicUrl } : {}),
    maxConcurrentExecutions: clampInt(input.maxConcurrentExecutions, 1, 64, base.maxConcurrentExecutions),
    maxQueueLength: clampInt(input.maxQueueLength, 1, 100_000, base.maxQueueLength),
    maxExecutionTimeout: clampInt(input.maxExecutionTimeout, 1, 7 * 86_400, base.maxExecutionTimeout),
    pruneMaxAgeDays: clampInt(input.pruneMaxAgeDays, 1, 3650, base.pruneMaxAgeDays),
    pruneMaxCount: clampInt(input.pruneMaxCount, 10, 10_000_000, base.pruneMaxCount),
    versionsMaxPerWorkflow: clampInt(input.versionsMaxPerWorkflow, 1, 10_000, base.versionsMaxPerWorkflow),
    pruneAgentSessions: typeof input.pruneAgentSessions === "boolean" ? input.pruneAgentSessions : base.pruneAgentSessions,
    providerRateLimits: input.providerRateLimits && typeof input.providerRateLimits === "object"
      ? Object.fromEntries(Object.entries(input.providerRateLimits)
        .filter(([, limit]) => typeof limit?.requestsPerMinute === "number" && limit.requestsPerMinute > 0)
        .map(([provider, limit]) => [provider, { requestsPerMinute: Math.floor(limit.requestsPerMinute) }]))
      : base.providerRateLimits,
    showWorkflowSessionsInSidebar: typeof input.showWorkflowSessionsInSidebar === "boolean"
      ? input.showWorkflowSessionsInSidebar
      : base.showWorkflowSessionsInSidebar,
    maxAgentProcesses: clampInt(input.maxAgentProcesses, 1, 64, base.maxAgentProcesses),
  };
}

const SETTINGS_KEY = "global";
export const VARIABLE_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export class SettingsRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  get(): GlobalWorkflowSettings {
    const row = this.db.prepare(`SELECT value FROM settings WHERE key = ?`).get(SETTINGS_KEY) as { value: string } | undefined;
    return normalizeGlobalSettings(parseJson<Partial<GlobalWorkflowSettings>>(row?.value, {}));
  }

  update(patch: Partial<GlobalWorkflowSettings>): GlobalWorkflowSettings {
    const next = normalizeGlobalSettings(patch, this.get());
    this.db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`)
      .run(SETTINGS_KEY, JSON.stringify(next));
    return next;
  }

  variables(): { key: string; value: string; updatedAt: string }[] {
    return (this.db.prepare(`SELECT key, value, updated_at FROM variables ORDER BY key`).all() as { key: string; value: string; updated_at: string }[])
      .map((row) => ({ key: row.key, value: row.value, updatedAt: row.updated_at }));
  }

  variableMap(): Record<string, string> {
    return Object.fromEntries(this.variables().map((row) => [row.key, row.value]));
  }

  /** Replaces the whole list (PUT semantics). */
  replaceVariables(items: { key: string; value: string }[]): { key: string; value: string; updatedAt: string }[] {
    const seen = new Set<string>();
    for (const item of items) {
      if (!VARIABLE_KEY_PATTERN.test(item.key)) throw new Error(`Invalid variable key: ${item.key}`);
      if (seen.has(item.key)) throw new Error(`Duplicate variable key: ${item.key}`);
      seen.add(item.key);
    }
    const now = new Date().toISOString();
    const previous = new Map(this.variables().map((row) => [row.key, row]));
    transaction(this.db, () => {
      this.db.exec(`DELETE FROM variables`);
      const insert = this.db.prepare(`INSERT INTO variables (key, value, updated_at) VALUES (?, ?, ?)`);
      for (const item of items) {
        const old = previous.get(item.key);
        insert.run(item.key, String(item.value), old && old.value === String(item.value) ? old.updatedAt : now);
      }
    });
    return this.variables();
  }
}

/** `$env` exposes only names listed in P2W_WORKFLOW_ENV_ALLOW (03 §2). */
export function allowedEnvironment(environment: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const names = (environment.P2W_WORKFLOW_ENV_ALLOW ?? "").split(",").map((name) => name.trim()).filter(Boolean);
  return Object.fromEntries(names.filter((name) => typeof environment[name] === "string").map((name) => [name, environment[name] as string]));
}
