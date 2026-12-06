// The Pi2Web bridge: a pi extension the server loads into every pi it starts
// (`--extension`). It reaches what pi's RPC mode lacks through pi's public
// extension API only, and talks to the server over the bridge channel
// (protocol.ts). Without the server's variables it does nothing, so a pi
// started by hand with it stays a plain pi.
import { connect } from "node:net";
import { fileURLToPath } from "node:url";
import { listProviders, queryUsage } from "./auth.ts";
import { AuthFlows } from "./auth-login.ts";
import { fetchCatalogs, providerNames, reloadModels } from "./models-catalog.ts";
import { testMcpServer } from "./mcp-test.ts";
import { listSkills, resolveResources } from "./resources.ts";
import { copySessionBranch } from "./session-copy.ts";
import { knownProviderIds, piDeviceId, piRuntime } from "./pi-runtime.ts";
import { BridgeError, Peer } from "./channel.ts";
import { CommandRunner } from "./commands.ts";
import { chatOnlyModelNotice } from "./chat-only-model.ts";
import { runsOutsideSandbox } from "./outside-tools.ts";
import { checkToolCall } from "./permissions.ts";
import { ToolPresets } from "./tools.ts";
import { SessionSandbox } from "./sandbox.ts";
import { setupSide } from "./side.ts";
import { appendSubagentEntries, registerSubagentTools } from "./subagents.ts";
import { appendDelegatedUsage } from "./delegated-usage.ts";
import { ChildRun } from "./subagent-run.ts";
import { ParentReports } from "./subagent-reports.ts";
import { applySubagentSelectors } from "./subagent-tools.ts";
import { prepareSubagent } from "./subagent-prepare.ts";
import { registerWorkflowTools } from "./workflow-tools.ts";
import { registerRemoteTools } from "./remote-tools.ts";
import { registerModelProxy } from "./model-proxy.ts";
import { sessionTitle } from "./session-title.ts";
import { ModelSource } from "./model-source.ts";
import { takeBridgeConfig, type BridgeConfig } from "./config.ts";
import { loadChosenMcp } from "./mcp.ts";
import type { ExtensionApi, ExtensionContext, SessionStartEvent } from "./pi-api.ts";
import { AUTH_EVENT, BRIDGE_COMMAND, BRIDGE_PROTOCOL, HANDSHAKE_TIMEOUT_MS, MODEL_EVENT, TO_BRIDGE, TO_SERVER, type BridgeSession } from "./protocol.ts";

export default async function bridge(pi: ExtensionApi): Promise<void> {
  const config = takeBridgeConfig();
  if (!config) return;
  // A workflow agent's MCP servers: pi runs with --no-mcp, only these connect (mcp.ts).
  if (config.mcpServers) {
    await loadChosenMcp(pi, config.mcpServers).catch(() => {
      process.stderr.write("pi2web bridge: the chosen MCP servers cannot be loaded; none is connected.\n");
    });
  }
  // One channel per extension instance: pi makes a new instance for a new,
  // forked or resumed session and on /reload, and shuts the old one down.
  let peer: Peer | undefined;
  const commands = new CommandRunner(() => pi.getCommands());
  pi.registerCommand(BRIDGE_COMMAND, { description: "Pi2Web (internal)", handler: (args, ctx) => commands.run(args, ctx) });
  const presets = new ToolPresets(pi);
  // The path pi loaded this extension from (BridgeHost passes it): the tools registered here are Pi2Web's own.
  const ownPath = fileURLToPath(new URL("./index.ts", import.meta.url));
  const sandbox = new SessionSandbox(pi, {
    socket: config.socket,
    required: config.sandboxRequired === true,
    grants: () => (peer ? peer.request(TO_SERVER.sandboxFolders) : Promise.reject(new Error("no server"))),
  });
  // A subagent's run (in its own pi) and the reports a parent waits for.
  const childRun = new ChildRun(pi);
  const reports = new ParentReports(pi, () => childRun.atLimit());
  // Registered as the bridge loads, before any session starts: no call runs unchecked.
  pi.on("tool_call", async (event, ctx) => {
    const limit = childRun.toolCallBlock();
    if (limit) return limit;
    const blocked = presets.mcpBlock(event.toolName) ?? sandbox.toolCallBlock(event, ctx.cwd);
    if (blocked) return { block: true, reason: blocked };
    return checkToolCall(peer, event, ctx, sandbox.asksBeforeOutside() && runsOutsideSandbox(pi, event.toolName, ownPath));
  });
  pi.on("turn_end", (event, ctx) => {
    childRun.turnEnd(event, ctx);
    reports.turnEnd(event, ctx);
  });
  pi.on("agent_settled", () => reports.settled());
  pi.on("user_bash", () => sandbox.userBash());
  pi.on("before_agent_start", (event, ctx) => {
    // A tool an extension registered late (an MCP server that connected since) is held to the selectors too.
    applySubagentSelectors(pi, ctx.sessionManager.getEntries(), ownPath);
    return presets.systemPrompt(event);
  });
  // pi gives a branch the tools its transcript recorded when the tree moves to it.
  pi.on("session_tree", (_event, ctx) => {
    presets.reapply();
    applySubagentSelectors(pi, ctx.sessionManager.getEntries(), ownPath);
  });

  pi.on("session_start", async (event, ctx) => {
    presets.load(ctx.sessionManager.getEntries());
    applySubagentSelectors(pi, ctx.sessionManager.getEntries(), ownPath);
    peer?.close();
    peer = await connectPeer(config, sessionOf(event, ctx), (channel) => {
      channel.handle(TO_BRIDGE.ping, () => ({ pong: true }));
      channel.handle(TO_BRIDGE.systemPrompt, () => ({ systemPrompt: ctx.getSystemPrompt() }));
      channel.handle(TO_BRIDGE.authProviders, async () => ({ providers: listProviders(ctx.modelRegistry, await knownProviderIds()) }));
      channel.handle(TO_BRIDGE.providerNames, (params) => providerNames(ctx.modelRegistry, params));
      channel.handle(TO_BRIDGE.modelsFetch, (params) => fetchCatalogs(ctx.modelRegistry, params));
      channel.handle(TO_BRIDGE.modelsReload, () => reloadModels(ctx.modelRegistry));
      channel.handle(TO_BRIDGE.sessionCopy, (params) => copySessionBranch(params));
      channel.handle(TO_BRIDGE.resourcesResolve, (params) => resolveResources(params));
      channel.handle(TO_BRIDGE.skillsList, (params) => listSkills(params));
      channel.handle(TO_BRIDGE.mcpTest, (params) => testMcpServer(params));
      // Logins run in the control process; their credential stays in pi (auth-login.ts).
      let deviceId = "";
      const logins = new AuthFlows({
        runtime: piRuntime,
        deviceId: () => deviceId,
        registry: () => ctx.modelRegistry,
        notify: (flowId, event) => channel.notify(AUTH_EVENT, { flowId, event }),
      });
      channel.handle(TO_BRIDGE.authLogin, async (params) => {
        deviceId ||= await piDeviceId(ctx.cwd);
        return logins.login(params);
      });
      channel.handle(TO_BRIDGE.authAnswer, (params) => logins.answer(params));
      channel.handle(TO_BRIDGE.authCancel, (params) => logins.cancel(params));
      channel.onClose(() => logins.close());
      channel.handle(TO_BRIDGE.providerUsage, (params) => {
        const providerId = (params as { providerId?: unknown } | undefined)?.providerId;
        if (typeof providerId !== "string") throw new BridgeError("bad_request", "Unsupported provider.");
        return queryUsage(ctx.modelRegistry, providerId);
      });
      channel.handle(TO_BRIDGE.prepareCommand, (params) => commands.prepare(params));
      channel.handle(TO_BRIDGE.commandOutcome, (params) => commands.outcome(params));
      channel.handle(TO_BRIDGE.sideSetup, (params) => setupSide(pi, params));
      channel.handle(TO_BRIDGE.subagentEntries, (params) => appendSubagentEntries(pi, params));
      channel.handle(TO_BRIDGE.subagentReport, (params) => reports.deliver(params, ctx));
      channel.handle(TO_BRIDGE.subagentReportWithdraw, (params) => reports.withdraw(params));
      channel.handle(TO_BRIDGE.usageAppend, (params) => appendDelegatedUsage(pi, params));
      channel.handle(TO_BRIDGE.subagentRun, (params) => childRun.start(params, ctx));
      channel.handle(TO_BRIDGE.subagentOutcome, () => childRun.outcome(ctx) ?? {});
      channel.handle(TO_BRIDGE.subagentPrepare, (params) => prepareSubagent(pi, ctx, params));
      channel.handle(TO_BRIDGE.toolsGet, () => presets.list());
      channel.handle(TO_BRIDGE.toolsSet, (params) => presets.set(params));
      channel.handle(TO_BRIDGE.sandboxGet, () => sandbox.current());
      channel.handle(TO_BRIDGE.sandboxSet, (params) => sandbox.set(params));
      channel.handle(TO_BRIDGE.sandboxRefresh, () => sandbox.refresh());
      channel.handle(TO_BRIDGE.sessionTitle, (params) => sessionTitle(ctx, params));
      // A remote PC's model requests, run with this pi's credentials (the server asks the control process only).
      const models = new ModelSource(() => ctx.modelRegistry, (id, event) => channel.notify(MODEL_EVENT, { id, event }));
      channel.handle(TO_BRIDGE.modelContext, (params) => models.context(params));
      channel.handle(TO_BRIDGE.modelStream, (params) => models.stream(params));
      channel.handle(TO_BRIDGE.modelAbort, (params) => models.abort(params));
      channel.onClose(() => models.close());
    });
    // Ready before pi reads its first command: a sandboxed session never runs a command outside.
    // After connecting: the granted folders come from the server.
    await sandbox.load(ctx.sessionManager.getEntries(), ctx.cwd, ctx.sessionManager.getSessionDir());
    // Before session_start ends: pi then builds the first request's tools.
    if (peer) {
      await registerSubagentTools(pi, peer, ctx.ui);
      await registerWorkflowTools(pi, peer);
      await registerRemoteTools(pi, peer);
      // On a remote PC that uses the orchestrator's models: before the runner sets the session's model.
      await registerModelProxy(pi, peer, ctx);
    }
    const notice = presets.chatOnly ? chatOnlyModelNotice(ctx) : undefined;
    if (notice) ctx.ui.notify(notice, "warning");
  });

  pi.on("session_shutdown", () => {
    reports.close();
    peer?.close();
    peer = undefined;
  });
}

function sessionOf(event: SessionStartEvent, ctx: ExtensionContext): BridgeSession {
  const file = ctx.sessionManager.getSessionFile();
  return { id: ctx.sessionManager.getSessionId(), ...(file ? { file } : {}), cwd: ctx.cwd, reason: String(event.reason) };
}

/**
 * Connects and says hello; undefined when the server is not there or refuses. pi reads its RPC input only after
 * session_start, so the channel is up before the first command. `register` adds the handlers before the channel
 * opens: a request the server sends right after its welcome can arrive with it and is read on open().
 */
export async function connectPeer(config: BridgeConfig, session: BridgeSession, register: (peer: Peer) => void = () => undefined): Promise<Peer | undefined> {
  const socket = connect(config.socket);
  const peer = new Peer(socket);
  try {
    peer.send({ t: "hello", v: BRIDGE_PROTOCOL, key: config.key, pid: process.pid, session });
    const answer = await peer.expect(HANDSHAKE_TIMEOUT_MS);
    if (answer.t !== "welcome") throw new Error("refused");
    register(peer);
    peer.open();
    return peer;
  } catch {
    peer.close();
    return undefined;
  }
}
