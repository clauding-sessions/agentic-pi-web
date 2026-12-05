// Settings › MCP Test: why a Test is blocked, its state and summary, and how its answer is kept per server.

import type { McpRefusalReason, McpResponse, McpTestResponse } from "@pi2web/shared/mcp-api-responses";
import type { McpServerInfo, McpServerStatus, McpTestResult } from "@pi2web/shared/mcp-api-types";
import type { McpActionFailure, McpTestRequestResult } from "@/lib/api/mcp";
import { mcpRowStateTone, mcpServerKey, type McpStateTone, mcpStatusTime } from "./rows";
import { type McpWriteBlock, mcpWriteBlock } from "./switches";

/**
 * Why Test cannot be used for a server, or undefined when it can. It is the
 * route's own check, so the button is never offered for a request that would
 * be refused: MCP off on the server (`mcpWritesOff()`; `-builtin:mcp` still
 * tests, as an explicit action), a project no decision trusts or a trust store
 * that cannot be read, an entry pi refuses, and one that references
 * P2W_PASSWORD. A switched-off entry can be tested before it is turned on.
 */
export type McpTestBlock = McpWriteBlock | "invalid" | "web-password";

export const MCP_TEST_BLOCK_KEYS: Record<McpTestBlock, string> = {
  "mcp-off": "mcp.test.blocked.mcp-off",
  "project-untrusted": "mcp.test.blocked.project-untrusted",
  "trust-unreadable": "mcp.test.blocked.trust-unreadable",
  invalid: "mcp.test.blocked.invalid",
  "web-password": "mcp.test.blocked.web-password",
};

export function mcpTestBlock(
  server: Pick<McpServerInfo, "scope" | "invalidError" | "validated" | "webPasswordField">,
  data: Pick<McpResponse, "mcp" | "project">,
): McpTestBlock | undefined {
  const block = mcpWriteBlock(server.scope, data);
  if (block) return block;
  if (server.invalidError !== undefined || !server.validated) return "invalid";
  if (server.webPasswordField) return "web-password";
  return undefined;
}

/**
 * A refusal of the test route in the words of a test: the reasons the route
 * shares with the switches would otherwise say Pi Web "changes" nothing, or
 * that it left a file "unchanged" (`mcp.reason.*` is worded for writes).
 * `server-missing`, the `cwd-*` reasons and the request guards read the same
 * for both, and `internal` shows the route's diagnostic.
 */
export const MCP_TEST_REFUSAL_KEYS: Partial<Record<McpRefusalReason, string>> = {
  "mcp-off": "mcp.test.blocked.mcp-off",
  "project-untrusted": "mcp.test.blocked.project-untrusted",
  "trust-unreadable": "mcp.test.blocked.trust-unreadable",
  "server-invalid": "mcp.test.blocked.invalid",
  "web-password": "mcp.test.blocked.web-password",
  "entry-not-object": "mcp.test.refused.entry-not-object",
  "invalid-request": "mcp.test.refused.invalid-request",
  unparsable: "mcp.test.refused.unparsable",
  "invalid-shape": "mcp.test.refused.invalid-shape",
  "link-dangling": "mcp.test.refused.link-dangling",
  "link-outside": "mcp.test.refused.link-outside",
  "not-a-file": "mcp.test.refused.not-a-file",
  "too-large": "mcp.test.refused.too-large",
  "too-many-servers": "mcp.test.refused.too-many-servers",
};

/** What a test does, by how the server is reached; a server that runs a shell command adds `MCP_TEST_SERIAL_KEY`. */
export const MCP_TEST_SERIAL_KEY = "mcp.test.serial";

/** The state line of a test result: its label and tone; a deadline that passed reads as no answer. */
export function mcpTestStateView(result: Pick<McpTestResult, "state" | "timedOut">): { key: string; tone: McpStateTone } {
  if (result.timedOut) return { key: MCP_TEST_STATE_KEYS.timedOut, tone: "error" };
  return { key: MCP_TEST_STATE_KEYS[result.state], tone: mcpRowStateTone(result.state) };
}

export const MCP_TEST_STATE_KEYS: Record<McpTestResult["state"] | "timedOut", string> = {
  connected: "mcp.test.state.connected",
  "needs-auth": "mcp.test.state.needs-auth",
  failed: "mcp.test.state.failed",
  timedOut: "mcp.test.state.timedOut",
};

/** The sentence after the state: what was listed, or why nothing was, with when and how long. */
export const MCP_TEST_SUMMARY_KEYS: Record<McpTestResult["state"] | "timedOut", string> = {
  connected: "mcp.test.summary.connected",
  "needs-auth": "mcp.test.summary.needs-auth",
  failed: "mcp.test.summary.failed",
  timedOut: "mcp.test.summary.timedOut",
};

/** The same for the connection a sign-in made right after storing new tokens (`afterSignIn`), which no Test made. */
export const MCP_SIGN_IN_SUMMARY_KEYS: Record<McpTestResult["state"] | "timedOut", string> = {
  connected: "mcp.signIn.summary.connected",
  "needs-auth": "mcp.signIn.summary.needs-auth",
  failed: "mcp.signIn.summary.failed",
  timedOut: "mcp.signIn.summary.timedOut",
};

export function mcpTestSummaryKey(result: Pick<McpTestResult, "state" | "timedOut" | "afterSignIn">): string {
  return (result.afterSignIn ? MCP_SIGN_IN_SUMMARY_KEYS : MCP_TEST_SUMMARY_KEYS)[result.timedOut ? "timedOut" : result.state];
}

/** Milliseconds as seconds with one decimal, for `{seconds}`. */
export function mcpSeconds(ms: number): string {
  return (Math.max(0, ms) / 1000).toFixed(1);
}

/** A Test the panel started for one server (by `mcpServerKey()`): running, the route's last answer, or why the request failed. */
export interface McpTestRun {
  running: boolean;
  /** When the panel sent the request of the test running now, or of the last one (`Date.now()`). */
  startedAt?: number;
  /**
   * When a Sign out of the server last worked: an answer to a test the panel
   * sent before it found tokens that are gone, and is dropped.
   */
  signedOutAt?: number;
  /** The last answer, for the entry as the route read it (its `configKey`). */
  response?: McpTestResponse;
  /** The request failed, was refused, or timed out. */
  error?: McpActionFailure;
  /** The last press waited past the deadline for another test of a server that runs a shell command and never ran. */
  queueTimedOut?: boolean;
  /**
   * The entry `error` and `queueTimedOut` are about: the one the press was for
   * (a refusal names none), or the one the route read. Neither is shown for an
   * entry edited since.
   */
  configKey?: string;
}

/**
 * Where a test request leaves its run: an answer replaces the last one, unless
 * it never left the queue (it found nothing, so the last result stays shown
 * beside a note); a failed request keeps the last answer and says why.
 * `pressedConfigKey` is the entry the panel listed when Test was pressed.
 */
export function mcpTestRunAfter(previous: McpTestRun | undefined, result: McpTestRequestResult, pressedConfigKey?: string): McpTestRun {
  const signedOutAt = previous?.signedOutAt;
  const marks = {
    ...(previous?.startedAt !== undefined ? { startedAt: previous.startedAt } : {}),
    ...(signedOutAt !== undefined ? { signedOutAt } : {}),
  };
  // Sent before a Sign out that worked: whatever it found was found with the tokens it removed.
  if (signedOutAt !== undefined && (previous?.startedAt ?? 0) <= signedOutAt) return { running: false, ...marks };
  const kept = previous?.response ? { response: previous.response } : {};
  if (!result.ok) {
    return { running: false, ...marks, ...kept, error: result.error, ...(pressedConfigKey !== undefined ? { configKey: pressedConfigKey } : {}) };
  }
  if (result.data.result.queueTimedOut) return { running: false, ...marks, ...kept, queueTimedOut: true, configKey: result.data.configKey };
  return { running: false, ...marks, response: result.data };
}

/**
 * Where a Sign out that worked leaves the server's run: the kept answer goes,
 * since the route forgot what connections found and the overview carries no
 * status, so the answer would otherwise show over it as Connected; a test
 * still running stays running, and its answer is dropped when it comes
 * (`signedOutAt`). No run, nothing to change.
 */
export function mcpTestRunAfterSignOut(previous: McpTestRun | undefined, now: number): McpTestRun | undefined {
  if (!previous) return undefined;
  return {
    running: previous.running,
    ...(previous.startedAt !== undefined ? { startedAt: previous.startedAt } : {}),
    signedOutAt: now,
  };
}

/** A server's run as its pane shows it: a failure or a queue timeout about another version of the entry is left out. */
export function mcpTestRunFor(run: McpTestRun | undefined, server: Pick<McpServerInfo, "configKey">): McpTestRun | undefined {
  if (!run || run.configKey === undefined || run.configKey === server.configKey) return run;
  return { running: run.running, ...(run.response ? { response: run.response } : {}) };
}

/**
 * Whether a test's answer says the listing is out of date, so the panel loads
 * it again, as it does after a refused change: the route refused with a
 * reason (the server is gone, the file no longer parses, the project lost its
 * trust, MCP was turned off), or it tested other content than the listing
 * shows (the entry was edited outside the panel), whose result the listing
 * would otherwise never show. A request that failed or timed out says nothing
 * about the files.
 */
export function mcpTestAnswerOutdates(
  result: McpTestRequestResult,
  listed: Pick<McpServerInfo, "configKey"> | undefined,
): boolean {
  if (!result.ok) return result.error.reason !== undefined && !result.error.timedOut;
  return listed?.configKey !== result.data.configKey;
}

/**
 * The overview with what the panel's own tests found: a test's answer becomes
 * the server's status when it is about the entry the listing shows (same
 * `configKey`) and newer than the status the overview carries. A load that
 * started before the test finished then cannot hide its result, and a result
 * for an entry edited since is not shown for the edited one.
 */
export function mcpWithTestResults(data: McpResponse, runs: Readonly<Record<string, McpTestRun>>): McpResponse {
  let changed = false;
  const servers = data.servers.map((server) => {
    const response = runs[mcpServerKey(server)]?.response;
    if (!response || response.configKey !== server.configKey) return server;
    if (server.status && mcpStatusTime(server.status) >= response.result.testedAt) return server;
    changed = true;
    const status: McpServerStatus = { ...response.result, origin: "test" };
    return { ...server, status };
  });
  return changed ? { ...data, servers } : data;
}
