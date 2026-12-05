// Settings › MCP sign-in: an OAuth flow lives on the server (/api/mcp/sign-in) and is polled here about once a second.
// A sign-in writes mcp-auth.json, never mcp.json, so it runs beside changes, as a Test does.

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { McpServerInfo } from "@pi2web/shared/mcp-api-types";
import { cancelMcpSignInFlow, getMcpSignIn, pasteMcpSignIn, postMcpSignIn } from "@/lib/api/mcp-sign-in";
import { mcpServerKey } from "@/lib/mcp-settings/rows";
import {
  MCP_SIGN_IN_POLL_MS,
  mcpSignInActive,
  mcpSignInJustEnded,
  type McpSignInRun,
  mcpSignInRunAfterCancel,
  mcpSignInRunAfterPaste,
  mcpSignInRunAfterPoll,
  mcpSignInRunAfterStart,
} from "@/lib/mcp-settings/sign-in";
import type { McpConfigLoad } from "@/lib/mcp-settings/view-state";

export function useMcpSignIns(cwd: string | null, loadRef: RefObject<McpConfigLoad>, refresh: () => Promise<void>) {
  // Sign-ins by server key.
  const [signIns, setSignIns] = useState<Record<string, McpSignInRun>>({});
  const signInsRef = useRef(signIns);
  signInsRef.current = signIns;
  const [pollRound, setPollRound] = useState(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    // Sign-ins are let go on close: they go on on the server, and Sign in joins one again.
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Sign in: the route starts the flow (or joins the one under way for the
  // server's URL) and answers at once. A refusal with a reason may mean the
  // listing is out of date, as for a test.
  const startSignIn = useCallback(async (server: McpServerInfo) => {
    const key = mcpServerKey(server);
    const current = signInsRef.current[key];
    if (current?.starting || mcpSignInActive(current)) return;
    setSignIns((runs) => ({ ...runs, [key]: { starting: true } }));
    const listing = loadRef.current;
    // As for Test: the project only when the listing covers it.
    const signInCwd = listing.state === "loaded" && listing.data.project ? cwd : null;
    const result = await postMcpSignIn({ scope: server.scope, name: server.name }, signInCwd);
    if (!mountedRef.current) return;
    setSignIns((runs) => ({ ...runs, [key]: mcpSignInRunAfterStart(result) }));
    if (!result.ok && result.error.reason !== undefined && !result.error.timedOut) void refresh();
  }, [cwd, loadRef, refresh]);

  const pasteSignIn = useCallback(async (server: McpServerInfo, flowId: string, value: string) => {
    const key = mcpServerKey(server);
    setSignIns((runs) => (runs[key]?.flow?.flowId === flowId
      ? { ...runs, [key]: { ...runs[key], pasting: true, pasteError: undefined } }
      : runs));
    const result = await pasteMcpSignIn(flowId, value);
    if (!mountedRef.current) return;
    setSignIns((runs) => {
      const next = mcpSignInRunAfterPaste(runs[key], flowId, result);
      return next === undefined || next === runs[key] ? runs : { ...runs, [key]: next };
    });
  }, []);

  const cancelSignIn = useCallback(async (server: McpServerInfo, flowId: string) => {
    const key = mcpServerKey(server);
    setSignIns((runs) => (runs[key]?.flow?.flowId === flowId ? { ...runs, [key]: { ...runs[key], cancelling: true } } : runs));
    const result = await cancelMcpSignInFlow(flowId);
    if (!mountedRef.current) return;
    setSignIns((runs) => {
      const next = mcpSignInRunAfterCancel(runs[key], flowId, result);
      return next === undefined || next === runs[key] ? runs : { ...runs, [key]: next };
    });
  }, []);

  // While a sign-in runs, the panel asks where it stands about once a second:
  // the flow moves on by itself when the browser reaches the loopback
  // listener. A round ends with a new round number, which schedules the next.
  const activeFlowsKey = Object.entries(signIns)
    .flatMap(([key, run]) => (mcpSignInActive(run) && run.flow ? [`${key}\u0001${run.flow.flowId}`] : []))
    .join("\u0002");
  useEffect(() => {
    if (!activeFlowsKey) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      for (const item of activeFlowsKey.split("\u0002")) {
        const [key, flowId] = item.split("\u0001");
        // A paste or cancel answered while this poll is out is newer than what it brings back.
        const sentVersion = signInsRef.current[key]?.version ?? 0;
        const result = await getMcpSignIn(flowId, undefined, controller.signal);
        if (controller.signal.aborted) return;
        setSignIns((runs) => {
          const next = mcpSignInRunAfterPoll(runs[key], flowId, result, Date.now(), sentVersion);
          return next === undefined || next === runs[key] ? runs : { ...runs, [key]: next };
        });
      }
      setPollRound((round) => round + 1);
    }, MCP_SIGN_IN_POLL_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [activeFlowsKey, pollRound]);

  // A sign-in that ended changed mcp-auth.json and recorded what connecting
  // found: the overview is read again, for Signed in and the Status row.
  const previousSignInsRef = useRef(signIns);
  useEffect(() => {
    const previous = previousSignInsRef.current;
    previousSignInsRef.current = signIns;
    if (Object.keys(signIns).some((key) => mcpSignInJustEnded(previous[key], signIns[key]))) void refresh();
  }, [signIns, refresh]);

  return { signIns, setSignIns, startSignIn, pasteSignIn, cancelSignIn };
}
