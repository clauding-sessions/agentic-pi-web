// Settings › MCP's Code mode choice, saved through `PUT /api/tools/settings`:
// automatic or always, on or only, and the inline budget. Each save has a
// deadline and answers with the value the route read back after writing.
import type { CodemodeInlineBudgetSetting, CodemodeMode, CodemodeModeSetting, McpCodemodePreference } from "@pi2web/shared/mcp-api-types";
import { requestMcpJson, withinDeadline, mcpJsonRequest, type FetchLike, type McpLoadFailure } from "./mcp";

// ---------------------------------------------------------------------------
// Saving the Code mode choice
// ---------------------------------------------------------------------------

/** How long a save may take; the switch is disabled meanwhile, as Refresh is during a load. */
export const MCP_CODEMODE_SAVE_TIMEOUT_MS = 15_000;

export type McpCodemodeSaveResult =
  | { ok: true; preference: McpCodemodePreference }
  | { ok: false; error: McpLoadFailure };

export type McpCodemodeModeSaveResult =
  | { ok: true; mode: CodemodeModeSetting }
  | { ok: false; error: McpLoadFailure };

export type McpCodemodeInlineBudgetSaveResult =
  | { ok: true; inlineBudget: CodemodeInlineBudgetSetting }
  | { ok: false; error: McpLoadFailure };

function isCodemodePreferenceValue(value: unknown): value is McpCodemodePreference {
  return value === "automatic" || value === "always";
}

function isCodemodeModeSetting(value: unknown): value is CodemodeModeSetting {
  if (value === null || typeof value !== "object") return false;
  const setting = value as Record<string, unknown>;
  return (setting.value === "on" || setting.value === "only")
    && (setting.invalid === undefined || typeof setting.invalid === "string");
}

function isInlineBudgetSetting(value: unknown): value is CodemodeInlineBudgetSetting {
  if (value === null || typeof value !== "object") return false;
  const setting = value as Record<string, unknown>;
  return (setting.value === undefined || typeof setting.value === "number")
    && (setting.invalid === undefined || typeof setting.invalid === "string");
}

/**
 * One change through `PUT /api/tools/settings`, answered with the value the
 * route read back after writing (picked from its answer by `stored`), which
 * is what the pane shows.
 */
async function requestToolSettingsChange<T>(
  change: Record<string, unknown>,
  stored: (data: Record<string, unknown>) => T | undefined,
  fetchImpl: FetchLike,
  signal: AbortSignal,
): Promise<{ ok: true; stored: T } | { ok: false; error: McpLoadFailure }> {
  const result = await requestMcpJson("/api/tools/settings", mcpJsonRequest("PUT", change, signal), fetchImpl, (data) => (
    data !== null && typeof data === "object" ? stored(data as Record<string, unknown>) : undefined
  ));
  return result.ok ? { ok: true, stored: result.data } : result;
}

async function requestCodemodeSave(
  preference: McpCodemodePreference,
  fetchImpl: FetchLike,
  signal: AbortSignal,
): Promise<McpCodemodeSaveResult> {
  const result = await requestToolSettingsChange(
    { codemode: preference },
    (data) => (isCodemodePreferenceValue(data.codemode) ? data.codemode : undefined),
    fetchImpl,
    signal,
  );
  return result.ok ? { ok: true, preference: result.stored } : result;
}

/**
 * Saves the Code mode choice through `PUT /api/tools/settings`, the only
 * writer of the global `defaultTools` (it shares its lock with the PowerShell
 * switch). A timed-out save may still land on the server, so the caller reads
 * the overview again afterwards either way.
 */
export async function saveMcpCodemodePreference(
  preference: McpCodemodePreference,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  signal?: AbortSignal,
  timeoutMs: number = MCP_CODEMODE_SAVE_TIMEOUT_MS,
): Promise<McpCodemodeSaveResult> {
  return withinDeadline<McpCodemodeSaveResult>(
    (deadlineSignal) => requestCodemodeSave(preference, fetchImpl, deadlineSignal),
    () => ({ ok: false, error: { error: `PUT /api/tools/settings did not answer within ${timeoutMs} ms`, timedOut: true } }),
    timeoutMs,
    signal,
  );
}

/**
 * Saves the global `codemode.mode` through `PUT /api/tools/settings`, which
 * writes it under the settings lock ("on", pi's default, removes the key). As
 * with the choice, the caller reads the overview again afterwards either way.
 */
export async function saveMcpCodemodeMode(
  mode: CodemodeMode,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  signal?: AbortSignal,
  timeoutMs: number = MCP_CODEMODE_SAVE_TIMEOUT_MS,
): Promise<McpCodemodeModeSaveResult> {
  return withinDeadline<McpCodemodeModeSaveResult>(
    async (deadlineSignal) => {
      const result = await requestToolSettingsChange(
        { codemodeMode: mode },
        (data) => (isCodemodeModeSetting(data.codemodeMode) ? data.codemodeMode : undefined),
        fetchImpl,
        deadlineSignal,
      );
      return result.ok ? { ok: true, mode: result.stored } : result;
    },
    () => ({ ok: false, error: { error: `PUT /api/tools/settings did not answer within ${timeoutMs} ms`, timedOut: true } }),
    timeoutMs,
    signal,
  );
}

/**
 * Saves the global `codemode.inlineBudget` through `PUT /api/tools/settings`,
 * which writes it under the settings lock; null removes it, giving sessions
 * pi's default. As with the choice, the caller reads the overview again
 * afterwards either way.
 */
export async function saveMcpCodemodeInlineBudget(
  budget: number | null,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  signal?: AbortSignal,
  timeoutMs: number = MCP_CODEMODE_SAVE_TIMEOUT_MS,
): Promise<McpCodemodeInlineBudgetSaveResult> {
  return withinDeadline<McpCodemodeInlineBudgetSaveResult>(
    async (deadlineSignal) => {
      const result = await requestToolSettingsChange(
        { codemodeInlineBudget: budget },
        (data) => (isInlineBudgetSetting(data.codemodeInlineBudget) ? data.codemodeInlineBudget : undefined),
        fetchImpl,
        deadlineSignal,
      );
      return result.ok ? { ok: true, inlineBudget: result.stored } : result;
    },
    () => ({ ok: false, error: { error: `PUT /api/tools/settings did not answer within ${timeoutMs} ms`, timedOut: true } }),
    timeoutMs,
    signal,
  );
}
