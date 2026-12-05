// A project folder's trust in pi's own store (@pi2web/pi-config, trust.ts)
// and what its `.pi/mcp.json` declares (read as Settings › MCP reads it,
// mcp/describe.ts). Trusting stops the folder's pi processes, which load the
// project's resources when they start again, never in the middle of a run.
// Refusals carry a `reason` the dialog translates.
import { realpath, stat } from "node:fs/promises";
import { isWithin, type FileScope } from "@pi2web/files";
import { TrustStore, TrustUnreadableError, canonical } from "@pi2web/pi-config";
import { ServiceError, type ServerContext } from "@pi2web/server";
import { readProjectMcpListing } from "./mcp/describe.ts";

export class ProjectTrust {
  readonly #ctx: ServerContext;
  readonly #scope: FileScope;
  readonly #store: TrustStore;

  constructor(ctx: ServerContext, scope: FileScope) {
    this.#ctx = ctx;
    this.#scope = scope;
    this.#store = new TrustStore(ctx.config.piAgentDir);
  }

  /** The folder's trust and its project MCP servers; the servers are listed even when the trust cannot be read. */
  async status(value: string | undefined) {
    const cwd = await this.#checkedCwd(value);
    const { home, piAgentDir } = this.#ctx.config;
    const decision = await this.#store.status(cwd, home).then((s) => s.decision === true, () => false);
    const listing = await readProjectMcpListing(piAgentDir, cwd, this.#scope, decision).catch(() => ({ mcpServers: [], mcpError: "The project's MCP file could not be listed" }));
    try {
      return { ...(await this.#store.status(cwd, home)), ...listing };
    } catch (error) {
      if (!(error instanceof TrustUnreadableError)) throw error;
      throw new ServiceError("failed", error.message, { reason: "trust-unreadable", ...listing });
    }
  }

  /** Trusts the folder and stops its pi processes; refused while one of them is busy. */
  async trust(value: string) {
    const cwd = await this.#checkedCwd(value);
    const { processes, config } = this.#ctx;
    try {
      const current = await this.#store.status(cwd, config.home);
      if (!current.requiresTrust) throw refusal("conflict", "trust-not-required", "This project has no resources that require trust");
      const folder = canonical(cwd);
      const affected = [];
      for (const proc of processes.sessions()) {
        if (isWithin(await realpath(proc.cwd).catch(() => proc.cwd), folder)) affected.push(proc);
      }
      if (affected.some((p) => p.busy)) throw refusal("conflict", "session-busy", "Wait for the active session to finish before trusting this project");
      const decisionPath = await this.#store.trust(cwd);
      await Promise.all(affected.map((p) => processes.close(p.sessionId)));
      return { requiresTrust: true, trusted: true, decision: true, decisionPath, inherited: false };
    } catch (error) {
      if (!(error instanceof TrustUnreadableError)) throw error;
      throw refusal("conflict", "trust-unreadable", error.message);
    }
  }

  /** Absolute, in the file scope as given, then a folder (Settings › MCP's check). */
  async #checkedCwd(value: string | undefined): Promise<string> {
    if (!value || !value.startsWith("/") || value.includes("\0")) throw refusal("invalid", "cwd-invalid", "cwd must be an absolute path");
    if (!(await this.#scope.allows(value))) throw refusal("forbidden", "cwd-denied", "Access denied");
    if (!(await stat(value)).isDirectory()) throw refusal("invalid", "cwd-not-directory", "Not a folder");
    return value;
  }
}

const refusal = (kind: "invalid" | "forbidden" | "conflict", reason: string, message: string) => new ServiceError(kind, message, { reason });
