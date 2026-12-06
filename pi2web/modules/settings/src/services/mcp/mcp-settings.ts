// Settings › MCP (ADR 0006): every change to an mcp.json file, each answered
// with the overview a fresh GET would give. A change is refused with a thrown
// `Refusal` (request.ts); a bulk switch answers each server's refusal as its
// result instead. Open sessions apply a change after /reload, as with `pi mcp add`.
import type { FileScope } from "@pi2web/files";
import { childEnv, piResources, type ServerContext } from "@pi2web/server";
import type { McpActionItemResult, McpActionResponse, McpServerRef } from "@pi2web/shared/mcp-api-responses";
import type { McpScope } from "@pi2web/shared/mcp-api-types";
import { findWebPasswordField } from "@pi2web/shared/mcp-config-values";
import { suggestFreeName } from "@pi2web/shared/mcp-import-names";
import { prepareMcpAdd, type McpAddRequest } from "./add.ts";
import { insertMcpServer, McpConfigWriteError, removeMcpServer, setMcpServerEnabledInProject, setMcpServerExposure, setMcpServersEnabled, type McpEnabledOutcome } from "./config-file.ts";
import { describeConfigs, readMcpServerDefinition } from "./describe.ts";
import { mcpHostInactive } from "./host-inactive.ts";
import { readMcpOverview } from "./overview.ts";
import { must, Refusal, validateProject, writeRefusal, writeTarget, type McpProject } from "./request.ts";
import { signOutMcpServer } from "./sign-out.ts";
import { trustFreshFolderAndWrite } from "./trust-fresh.ts";
import { holdRemovedEntry, returnRemovedEntry, takeRemovedEntry } from "./undo.ts";
import { VALUE_PARSERS, type MCP_EXPOSURES } from "./validate.ts";

type Exposure = (typeof MCP_EXPOSURES)[number];
type Overview = McpActionResponse;

export class McpSettings {
  readonly #ctx: ServerContext;
  readonly #scope: FileScope;
  readonly #agentDir: string;
  readonly #home: string;

  constructor(ctx: ServerContext, scope: FileScope) {
    this.#ctx = ctx;
    this.#scope = scope;
    this.#agentDir = ctx.config.piAgentDir;
    this.#home = ctx.config.home;
  }

  /** The panel's folder, checked; none without a cwd. */
  async project(cwd: unknown): Promise<McpProject | undefined> {
    return cwd === undefined || cwd === null ? undefined : must(await validateProject(cwd, this.#scope));
  }

  /** The overview, read from files and pi's resolver (nothing runs); `extra` says what a change did. */
  async overview(project: McpProject | undefined, extra: Partial<McpActionResponse> = {}): Promise<Overview> {
    const resolve = async (cwd: string, trusted: boolean) => (await piResources(this.#ctx.processes, { cwd, trusted })).resources.filter((r) => r.type === "extensions");
    const [overview, hostInactive] = await Promise.all([
      readMcpOverview({ agentDir: this.#agentDir, home: this.#home, resolve, ...(project ? { project } : {}) }),
      mcpHostInactive(this.#ctx, project?.cwd),
    ]);
    return { ...overview, ...(hostInactive ? { hostInactive } : {}), ...extra };
  }

  /** One server on or off: refused as a whole. */
  async switchOne(project: McpProject | undefined, server: McpServerRef, enabled: boolean): Promise<Overview> {
    const target = must(await this.#target(server.scope, project));
    try {
      const { value, path } = await setMcpServersEnabled(target, [server.name], enabled, enabled ? webPassword : undefined);
      for (const outcome of value) throwIfRefused(outcome, path);
    } catch (error) {
      throw asRefusal(error);
    }
    return this.overview(project);
  }

  /** Many servers on or off: each server's refusal is its result. */
  async switchMany(project: McpProject | undefined, servers: McpServerRef[], enabled: boolean): Promise<Overview> {
    const results = new Map<string, McpActionItemResult>();
    for (const fileScope of ["global", "project"] as const) {
      const group = servers.filter((s) => s.scope === fileScope);
      if (group.length === 0) continue;
      const target = await this.#target(fileScope, project);
      if (target instanceof Refusal) {
        for (const s of group) results.set(refKey(s), target.item(s));
        continue;
      }
      try {
        const { value, path } = await setMcpServersEnabled(target, group.map((s) => s.name), enabled, enabled ? webPassword : undefined);
        for (const outcome of value) {
          const server = { scope: fileScope, name: outcome.name };
          results.set(refKey(server), outcomeRefusal(outcome, path)?.item(server) ?? server);
        }
      } catch (error) {
        for (const s of group) results.set(refKey(s), writeRefusal(error).item(s));
      }
    }
    return this.overview(project, { results: servers.map((s) => results.get(refKey(s)) ?? s) });
  }

  async setExposure(project: McpProject | undefined, server: McpServerRef, exposure: Exposure): Promise<Overview> {
    const target = must(await this.#target(server.scope, project));
    try {
      const { value, path } = await setMcpServerExposure(target, server.name, exposure);
      throwIfRefused(value, path);
    } catch (error) {
      throw asRefusal(error);
    }
    return this.overview(project);
  }

  /** A global server on or off in the project's file. */
  async setInProject(project: McpProject | undefined, name: string, enabled: boolean): Promise<Overview> {
    const target = must(await this.#target("project", project));
    if (target.scope !== "project") throw new Refusal(500, "internal", "No project file to write to");
    const global = await readMcpServerDefinition({ agentDir: this.#agentDir, scope: "global", name });
    if (!global) throw new Refusal(409, "server-missing", `The global mcp.json does not define MCP server "${name}"`, { name });
    if (global.info.invalidError !== undefined || !global.config) throw new Refusal(409, "server-invalid", global.info.invalidError ?? "cannot be read", { name });
    if (enabled && findWebPasswordField(global.config, VALUE_PARSERS)) throw webPasswordRefusal(name);
    try {
      const { value, path } = await setMcpServerEnabledInProject(target, name, enabled);
      throwIfRefused(value, path);
    } catch (error) {
      throw asRefusal(error);
    }
    return this.overview(project);
  }

  /** Removes the entry and holds it for a minute, so `undo` can put it back. */
  async remove(project: McpProject | undefined, server: McpServerRef): Promise<Overview> {
    const target = must(await this.#target(server.scope, project));
    let removed: Awaited<ReturnType<typeof removeMcpServer>>;
    try {
      removed = await removeMcpServer(target, server.name);
    } catch (error) {
      throw writeRefusal(error);
    }
    const { entry, index } = removed.value;
    const { token, expiresAt } = holdRemovedEntry({ ...server, path: removed.path, ...(target.scope === "project" ? { cwd: target.cwd } : {}), entry, index });
    return this.overview(project, { undo: { ...server, token, path: removed.path, expiresInMs: Math.max(0, expiresAt - Date.now()) } });
  }

  /** Puts a removed entry back where it was; refused, it stays held. */
  async undo(project: McpProject | undefined, token: string): Promise<Overview> {
    const held = takeRemovedEntry(token);
    if (!held) throw new Refusal(410, "undo-unavailable", "Nothing to undo: the removal is unknown, already undone, or older than 60 seconds");
    try {
      const heldProject = held.scope === "project" ? must(await validateProject(held.cwd, this.#scope)) : undefined;
      const target = must(await this.#target(held.scope, heldProject));
      await insertMcpServer(target, held.name, held.entry, held.index);
    } catch (error) {
      returnRemovedEntry(held);
      if (error instanceof McpConfigWriteError && error.reason === "name-taken") {
        throw new Refusal(409, "undo-name-taken", `${error.path} defines "${held.name}" again, so the removal is not undone`, { path: error.path, name: held.name });
      }
      throw asRefusal(error);
    }
    return this.overview(project, { restored: { scope: held.scope, name: held.name } });
  }

  /** Forgets the server's stored OAuth tokens (`pi mcp logout`). */
  async signOut(project: McpProject | undefined, server: McpServerRef): Promise<Overview> {
    const removed = must(await signOutMcpServer(this.#ctx, { ...server, ...(project ? { project } : {}) }));
    return this.overview(project, { signedOut: { ...server, removed } });
  }

  /**
   * Adds a pasted server. With `trustFolder` a fresh project folder is
   * trusted for the write, and the trust taken back when the write fails.
   */
  async add(project: McpProject | undefined, request: McpAddRequest, trustFolder: boolean): Promise<Overview> {
    const fileScope = request.scope;
    if (fileScope === "project" && !project) throw new Refusal(400, "invalid-request", "A project server needs the project's cwd");
    const trustFirst = fileScope === "project" && trustFolder && project !== undefined;
    const target = trustFirst ? undefined : must(await this.#target(fileScope, project));
    const prepared = prepareMcpAdd(request, { takenNames: await this.#namesInFile(project, fileScope), environment: childEnv(process.env) });
    if (!prepared.ok) {
      const { status, reason, error, ok: _ok, ...params } = prepared;
      throw new Refusal(status, reason, error, params);
    }
    const { name, entry } = prepared;
    if (trustFirst && project) return this.#addTrustingFolder(project, name, entry);
    if (!target) throw new Refusal(500, "internal", "No file to write to");
    try {
      const { path } = await insertMcpServer(target, name, entry);
      return this.overview(project, { added: { scope: fileScope, name, path } });
    } catch (error) {
      throw await this.#insertRefusal(error, project, fileScope);
    }
  }

  async #addTrustingFolder(project: McpProject, name: string, entry: unknown): Promise<Overview> {
    const projectTarget = { scope: "project" as const, cwd: project.cwd, fileScope: project.scope };
    const result = await trustFreshFolderAndWrite(project.cwd, () => insertMcpServer(projectTarget, name, entry), { agentDir: this.#agentDir, home: this.#home, knownFolders: await this.#scope.roots() });
    if (!result.ok) {
      if (result.reason === "trust-too-broad") throw new Refusal(409, "trust-too-broad", result.error, { breadth: result.breadth });
      if (result.reason === "folder-not-fresh") throw new Refusal(409, "folder-not-fresh", result.error, result.status ? { trust: result.status } : {});
      if (result.reason === "trust-unreadable") throw new Refusal(409, "trust-unreadable", result.error);
      const failure = await this.#insertRefusal(result.writeError, project, "project");
      if (result.rollbackError === undefined) throw failure;
      throw new Refusal(failure.status, failure.reason, `${failure.error}; the folder stays trusted, since taking the trust back failed: ${result.rollbackError}`, {
        ...failure.params,
        trustKept: true,
        ...(result.status ? { trust: result.status } : {}),
      });
    }
    // The control process reads trust once; it starts again with the new decision.
    await this.#ctx.processes.close("control");
    return this.overview(project, { added: { scope: "project", name, path: result.value.path }, trust: result.status, trustedFolder: true });
  }

  /** A taken name comes with a free one to suggest. */
  async #insertRefusal(error: unknown, project: McpProject | undefined, fileScope: McpScope): Promise<Refusal> {
    if (error instanceof McpConfigWriteError && error.reason === "name-taken" && error.serverName !== undefined) {
      const suggestedName = suggestFreeName(error.serverName, await this.#namesInFile(project, fileScope));
      return new Refusal(409, "name-taken", error.message, { path: error.path, name: error.serverName, suggestedName });
    }
    return writeRefusal(error);
  }

  #target(fileScope: McpScope, project: McpProject | undefined) {
    return writeTarget(fileScope, project, this.#agentDir, this.#home);
  }

  async #namesInFile(project: McpProject | undefined, fileScope: McpScope): Promise<string[]> {
    const read = await describeConfigs({ agentDir: this.#agentDir, ...(fileScope === "project" && project ? { project } : {}) }).catch(() => ({ described: [] }));
    return read.described.filter((d) => d.info.scope === fileScope).map((d) => d.info.name);
  }
}

const refKey = (s: McpServerRef) => `${s.scope}\0${s.name}`;

/** Turning a server on is refused while it references P2W_PASSWORD. */
const webPassword = (_name: string, entry: Record<string, unknown>) => (findWebPasswordField(entry, VALUE_PARSERS) ? ("web-password" as const) : undefined);

const webPasswordRefusal = (name: string) => new Refusal(409, "web-password", `"${name}" references P2W_PASSWORD, so Pi2Web does not turn it on`, { name });

/** Why a writer left one server unchanged, if it did. */
function outcomeRefusal(outcome: McpEnabledOutcome<"web-password">, path: string): Refusal | undefined {
  const { name } = outcome;
  if (outcome.outcome === "missing") return new Refusal(409, "server-missing", `${path} does not define MCP server "${name}"`, { path, name });
  if (outcome.outcome === "not-an-object") return new Refusal(409, "entry-not-object", `${path} defines MCP server "${name}" as something other than an object, so it has nothing to switch`, { path, name });
  if (outcome.outcome === "refused") return webPasswordRefusal(name);
  return undefined;
}

function throwIfRefused(outcome: McpEnabledOutcome<"web-password">, path: string): void {
  const refused = outcomeRefusal(outcome, path);
  if (refused) throw refused;
}

/** A refusal stays one; anything else is a writer's failure. */
const asRefusal = (error: unknown): Refusal => (error instanceof Refusal ? error : writeRefusal(error));
