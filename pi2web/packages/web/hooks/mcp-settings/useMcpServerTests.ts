// Settings › MCP Test: one POST /api/mcp/test per server at a time, beside any change, its answer kept per server.

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { McpServerInfo } from "@pi2web/shared/mcp-api-types";
import { postMcpTest } from "@/lib/api/mcp";
import { mcpServerKey } from "@/lib/mcp-settings/rows";
import { mcpTestAnswerOutdates, type McpTestRun, mcpTestRunAfter } from "@/lib/mcp-settings/test-runs";
import type { McpConfigLoad } from "@/lib/mcp-settings/view-state";

export function useMcpServerTests(cwd: string | null, loadRef: RefObject<McpConfigLoad>, refresh: () => Promise<void>) {
  // Tests by server key. A test writes no file, so it runs beside changes and other tests.
  const [tests, setTests] = useState<Record<string, McpTestRun>>({});
  // The test request on its way for each server, by key; an entry is only an identity.
  const testRequestsRef = useRef(new Map<string, object>());

  useEffect(() => {
    const testRequests = testRequestsRef.current;
    return () => {
      // Tests are let go, never aborted: the route stops a test nobody waits
      // for and records nothing, while one left running records its result
      // for the next time Settings opens.
      testRequests.clear();
    };
  }, []);

  // One test per server at a time; the route joins presses from other tabs too.
  // Its answer is kept per server and shown over the listing's status while it
  // is the newer one (`mcpWithTestResults()`), so a load already on its way
  // cannot hide it. An answer that shows the listing is out of date (a
  // refusal, or a test of content the listing does not show) loads it again.
  const testServer = useCallback(async (server: McpServerInfo) => {
    const key = mcpServerKey(server);
    if (testRequestsRef.current.has(key)) return;
    const request = {};
    testRequestsRef.current.set(key, request);
    setTests((runs) => ({ ...runs, [key]: { ...runs[key], running: true, startedAt: Date.now(), error: undefined, queueTimedOut: undefined, configKey: undefined } }));
    const current = loadRef.current;
    // As for a change: the project only when the listing covers it. A global stdio server runs there, else in the home folder.
    const testCwd = current.state === "loaded" && current.data.project ? cwd : null;
    const result = await postMcpTest({ scope: server.scope, name: server.name }, testCwd);
    // Closed meanwhile: nothing is left to update.
    if (testRequestsRef.current.get(key) !== request) return;
    testRequestsRef.current.delete(key);
    setTests((runs) => ({ ...runs, [key]: mcpTestRunAfter(runs[key], result, server.configKey) }));
    const listing = loadRef.current;
    const listed = listing.state === "loaded" ? listing.data.servers.find((item) => mcpServerKey(item) === key) : undefined;
    if (mcpTestAnswerOutdates(result, listed)) void refresh();
  }, [cwd, loadRef, refresh]);

  return { tests, setTests, testServer };
}
