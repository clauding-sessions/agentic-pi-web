// Settings › MCP Test and OAuth sign-in (Pi Web's app/api/mcp/test and
// sign-in). Each connection may run what the entry runs (its command,
// `!command` values), so it passes every check a session's start would
// (readConnectableEntry): read from its file, valid, no P2W_PASSWORD, a
// project entry only in a trusted folder. A global stdio server runs in the
// panel's folder when it has one, else in the home folder. Refused with a
// thrown `Refusal` (request.ts).
import type { FileScope } from "@pi2web/files";
import type { ServerContext } from "@pi2web/server";
import type { McpServerRef } from "@pi2web/shared/mcp-api-responses";
import type { McpTestResult } from "@pi2web/shared/mcp-api-types";
import { mcpOAuthUrl } from "./files.ts";
import { must, readConnectableEntry, Refusal, validateProject, type ConnectableEntry, type McpProject } from "./request.ts";
import { cancelMcpSignIn, pasteMcpSignInRedirect, readMcpSignIn, startMcpSignIn } from "./sign-in.ts";
import { piMcpPlace } from "./sign-out.ts";
import { recordMcpStatus } from "./status.ts";
import { testMcpServer } from "./test.ts";

type SignInFlow = NonNullable<ReturnType<typeof readMcpSignIn>>;

const unknownFlow = () => new Refusal(404, "sign-in-unknown", "No sign-in has that id: it ended over a minute ago, or Pi2Web restarted");

export class McpConnections {
  readonly #ctx: ServerContext;
  readonly #scope: FileScope;

  constructor(ctx: ServerContext, scope: FileScope) {
    this.#ctx = ctx;
    this.#scope = scope;
  }

  /** pi connects the server once; the result is also its last status. */
  async test(server: McpServerRef, cwd: unknown) {
    const { entry, project } = await this.#entry(server, cwd);
    return { scope: entry.scope, name: entry.name, configKey: entry.configKey, result: await this.#test(entry, project) };
  }

  /** Starts `pi mcp login`, or joins the sign-in already running for the server. */
  async signIn(server: McpServerRef, cwd: unknown): Promise<SignInFlow & { joined?: true }> {
    const { entry, project } = await this.#entry(server, cwd);
    const url = mcpOAuthUrl(entry.config);
    if (url === undefined) throw new Refusal(409, "sign-in-not-oauth", `MCP server "${entry.name}" does not use OAuth: only an HTTP server without an Authorization header does`, { name: entry.name });
    const place = await piMcpPlace(entry.scope, entry.override, project);
    const { flow, joined } = await startMcpSignIn({
      scope: entry.scope,
      name: entry.name,
      configKey: entry.configKey,
      url,
      config: entry.config,
      ...(place.local ? { cwd: place.cwd } : {}),
      spawn: (args, options) => this.#ctx.processes.spawnCli(args, options),
      path: process.env.PATH ?? "",
      afterSignIn: () => this.#test(entry, project, true),
    });
    if (!place.local) await place.cleanup();
    return { ...flow, ...(joined ? { joined: true as const } : {}) };
  }

  /** Where a sign-in stands (the panel polls). */
  flow(flowId: string | undefined): SignInFlow {
    const flow = flowId === undefined ? undefined : readMcpSignIn(flowId);
    if (!flow) throw unknownFlow();
    return flow;
  }

  /** The address the browser was sent back to. */
  async paste(flowId: string | undefined, redirectUrl: unknown): Promise<SignInFlow> {
    if (flowId === undefined) throw unknownFlow();
    const result = await pasteMcpSignInRedirect(flowId, redirectUrl);
    if (!result.ok) throw new Refusal(result.status, result.reason, result.error);
    return result.flow;
  }

  cancel(flowId: string | undefined): SignInFlow {
    const flow = flowId === undefined ? undefined : cancelMcpSignIn(flowId);
    if (!flow) throw unknownFlow();
    return flow;
  }

  async #entry(server: McpServerRef, cwd: unknown): Promise<{ entry: ConnectableEntry; project?: McpProject }> {
    const project = cwd === undefined || cwd === null ? undefined : must(await validateProject(cwd, this.#scope));
    const { piAgentDir: agentDir, home } = this.#ctx.config;
    const entry = must(await readConnectableEntry({ agentDir, home, ...server, ...(project ? { project } : {}) }));
    return { entry, ...(project ? { project } : {}) };
  }

  async #test(entry: ConnectableEntry, project: McpProject | undefined, afterSignIn = false): Promise<McpTestResult> {
    const result = await testMcpServer(this.#ctx, entry.name, entry.config, project?.cwd ?? this.#ctx.config.home);
    const recorded = afterSignIn ? { ...result, afterSignIn: true as const } : result;
    recordMcpStatus(entry, entry.configKey, { origin: "test", ...recorded });
    return recorded;
  }
}
