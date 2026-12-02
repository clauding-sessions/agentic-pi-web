// Settings › MCP's sign-in through pi's own `pi mcp login` (no terminal): pi
// connects once, prints the authorization URL, waits for the browser on its
// loopback callback and stores the tokens in mcp-auth.json itself. Pi2Web
// reads the URL from pi's output and polls nothing else. A browser on
// another device cannot reach that callback, so the panel takes the address
// it was sent back to, checks that it is this sign-in's answer (same callback
// and `state`, a `code` or the server's refusal) and hands it to pi's
// listener with one request to 127.0.0.1. pi would also open a browser on
// the server's desktop; a `xdg-open`/`open` that does nothing comes first on
// its PATH, since the panel opens the page in the user's own browser.
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { killProcessGroup } from "@pi2web/server";
import type { McpServerRef, McpSignInFailure, McpSignInFlowInfo, McpSignInPhase } from "@pi2web/shared/mcp-api-responses";
import type { McpTestResult } from "@pi2web/shared/mcp-api-types";
import type { McpServerConfig } from "@pi2web/shared/mcp-types";
import { maskLiterals } from "./test.ts";

export const SIGN_IN_TIMEOUT_MS = 300_000;
const KEEP_ENDED_MS = 60_000;
const ENDED: McpSignInPhase[] = ["done", "failed", "cancelled", "expired"];

export interface SignInStart extends McpServerRef {
  configKey: string;
  url: string;
  config: McpServerConfig;
  /** Where pi runs: the project for a project entry (`-l`), else an empty folder. */
  cwd?: string;
  /** Starts pi with these arguments (ProcessManager.spawnCli); `PATH` is the one to give it. */
  spawn: (args: readonly string[], options: { cwd: string; env: Record<string, string> }) => ChildProcess;
  /** The server's PATH, behind which pi finds no browser to open. */
  path: string;
  /** The connection after the tokens are stored, recorded as the server's status. */
  afterSignIn: () => Promise<McpTestResult | undefined>;
}

interface Flow {
  info: McpSignInFlowInfo;
  url: string;
  config: McpServerConfig;
  startedAt: number;
  child?: ChildProcess;
  callback?: URL;
  state?: string;
}

const flows = new Map<string, Flow>();

function snapshot(flow: Flow): McpSignInFlowInfo {
  const ended = ENDED.includes(flow.info.phase);
  return { ...flow.info, expiresInMs: ended ? 0 : Math.max(0, flow.startedAt + SIGN_IN_TIMEOUT_MS - Date.now()) };
}

function end(flow: Flow, phase: McpSignInPhase, extra: Partial<McpSignInFlowInfo> = {}): void {
  if (ENDED.includes(flow.info.phase)) return;
  Object.assign(flow.info, { phase, ...extra });
  setTimeout(() => flows.delete(flow.info.flowId), KEEP_ENDED_MS).unref();
}

/** A `PATH` whose `xdg-open` and `open` do nothing, for pi's attempt to open a browser on this machine. */
async function quietBrowserDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "p2w-noopen-"));
  for (const name of ["xdg-open", "open"]) {
    await writeFile(join(dir, name), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    await chmod(join(dir, name), 0o700);
  }
  return dir;
}

/** Starts a sign-in, or joins the one under way for the same server and URL. */
export async function startMcpSignIn(start: SignInStart): Promise<{ flow: McpSignInFlowInfo; joined: boolean }> {
  for (const flow of flows.values()) {
    if (!ENDED.includes(flow.info.phase) && flow.url === start.url && flow.info.name === start.name) return { flow: snapshot(flow), joined: true };
  }
  const flowId = randomUUID();
  const flow: Flow = { info: { flowId, scope: start.scope, name: start.name, configKey: start.configKey, phase: "connecting", expiresInMs: SIGN_IN_TIMEOUT_MS }, url: start.url, config: start.config, startedAt: Date.now() };
  flows.set(flowId, flow);
  const noOpen = await quietBrowserDir();
  const cwd = start.cwd ?? (await mkdtemp(join(tmpdir(), "p2w-signin-")));
  const args = ["mcp", "login", start.name, ...(start.scope === "project" ? ["-l"] : []), "--timeout", String(SIGN_IN_TIMEOUT_MS / 1000)];
  let child: ChildProcess;
  try {
    child = start.spawn(args, { cwd, env: { PATH: `${noOpen}${delimiter}${start.path}`, FORCE_COLOR: "0", NO_COLOR: "1" } });
  } catch {
    end(flow, "failed", { failure: "internal", error: "pi could not be started" });
    await rm(noOpen, { recursive: true, force: true });
    return { flow: snapshot(flow), joined: false };
  }
  flow.child = child;
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout = (stdout + chunk.toString("utf8")).slice(-64 * 1024);
    const url = /in your browser:\n(\S+)/.exec(stdout)?.[1];
    if (url && flow.info.phase === "connecting" && URL.canParse(url)) {
      const authorization = new URL(url);
      const redirect = authorization.searchParams.get("redirect_uri");
      flow.state = authorization.searchParams.get("state") ?? undefined;
      flow.callback = loopbackCallback(redirect);
      Object.assign(flow.info, { phase: "authorize", authorizationUrl: url, ...(redirect ? { redirectUrl: redirect } : {}) });
    }
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-16 * 1024);
  });
  const cleanup = () => Promise.all([rm(noOpen, { recursive: true, force: true }), start.cwd ? undefined : rm(cwd, { recursive: true, force: true })]);
  child.on("error", () => {
    end(flow, "failed", { failure: "internal", error: "pi could not be started" });
    void cleanup();
  });
  child.on("close", (code) => {
    void cleanup();
    if (flow.info.phase === "cancelled") return;
    const output = `${stdout}\n${stderr}`;
    if (code === 0) {
      const already = /Already signed in/.test(output);
      flow.info.phase = "finishing";
      void start.afterSignIn().then(
        (result) => end(flow, "done", { ...(already ? { alreadySignedIn: true as const } : {}), ...(result ? { result } : {}) }),
        () => end(flow, "done", already ? { alreadySignedIn: true } : {}),
      );
      return;
    }
    const line = stderr.split("\n").map((l) => l.trim()).find(Boolean) ?? `pi exited with code ${code}`;
    if (/cancelled or not completed within/.test(line)) return end(flow, "expired");
    const connect = /failed to connect: (.*)$/.exec(line);
    if (connect) {
      const result: McpTestResult = { state: "failed", error: maskLiterals(connect[1] ?? "", start.config), tools: [], toolCount: 0, durationMs: Date.now() - flow.startedAt, testedAt: Date.now() };
      return end(flow, "failed", { failure: "connect-failed" as McpSignInFailure, result });
    }
    end(flow, "failed", { failure: "sign-in-failed", error: maskLiterals(line.replace(/^Sign-in to MCP server "[^"]*" failed: /, ""), start.config) });
  });
  return { flow: snapshot(flow), joined: false };
}

export const readMcpSignIn = (flowId: string): McpSignInFlowInfo | undefined => {
  const flow = flows.get(flowId);
  return flow && snapshot(flow);
};

/**
 * pi's callback listener is on loopback over http. The address comes from the
 * authorization URL pi prints, which a hostile authorization server may have
 * shaped: anything but a loopback callback is never sent a request (no SSRF).
 */
export function loopbackCallback(value: string | null): URL | undefined {
  if (!value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
  return url.protocol === "http:" && loopback && !url.username && !url.password ? url : undefined;
}

function stop(child: ChildProcess | undefined): void {
  if (child) killProcessGroup(child, "SIGTERM");
}

export function cancelMcpSignIn(flowId: string): McpSignInFlowInfo | undefined {
  const flow = flows.get(flowId);
  if (!flow) return undefined;
  if (!ENDED.includes(flow.info.phase)) {
    end(flow, "cancelled");
    stop(flow.child);
  }
  return snapshot(flow);
}

export type PasteResult = { ok: true; flow: McpSignInFlowInfo } | { ok: false; status: number; reason: "sign-in-unknown" | "sign-in-not-waiting" | "redirect-invalid" | "redirect-state-mismatch" | "redirect-no-code" | "redirect-denied"; error: string };

/** The address the browser was sent back to, checked and handed to pi's loopback listener. */
export async function pasteMcpSignInRedirect(flowId: string, pasted: unknown): Promise<PasteResult> {
  const flow = flows.get(flowId);
  if (!flow) return { ok: false, status: 404, reason: "sign-in-unknown", error: "No sign-in has that id: it ended over a minute ago, or Pi2Web restarted" };
  if (flow.info.phase !== "authorize" || !flow.callback) return { ok: false, status: 409, reason: "sign-in-not-waiting", error: "The sign-in is not waiting for a redirected address" };
  const text = typeof pasted === "string" ? pasted.trim() : "";
  if (!text || text.length > 8192 || !URL.canParse(text)) return { ok: false, status: 400, reason: "redirect-invalid", error: "That is not a URL" };
  const url = new URL(text);
  const params = url.searchParams;
  if (params.get("state") !== flow.state) return { ok: false, status: 400, reason: "redirect-state-mismatch", error: "That address belongs to another sign-in" };
  const denied = params.get("error");
  if (denied) return { ok: false, status: 400, reason: "redirect-denied", error: (params.get("error_description") ?? denied).slice(0, 500) };
  if (!params.get("code")) return { ok: false, status: 400, reason: "redirect-no-code", error: "That address carries no authorization code" };
  // Only to pi's own callback, whatever host the pasted address names.
  const target = new URL(flow.callback.href);
  target.search = url.search;
  flow.info.phase = "finishing";
  try {
    await fetch(target, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
  } catch {
    // pi reports the outcome by exiting; a callback it no longer serves ends the flow there.
  }
  return { ok: true, flow: snapshot(flow) };
}
