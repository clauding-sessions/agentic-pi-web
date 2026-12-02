// A models.json draft tried with pi itself, before it is saved: the Models
// panel's Test (one short request to a model) and the API key discovery needs
// (`pi auth print-api-key`). pi has no option for another models.json, so each
// probe gets a private agent dir (mkdtemp, 0700) holding the draft provider
// alone, a link to the user's auth.json (pi resolves stored keys and refreshes
// OAuth tokens through it, under pi's own lock on the real file), a link to
// pi's catalog store, and settings that turn retries off. pi runs there with
// no tools, extensions, skills, context files, MCP or session, offline, the
// prompt on stdin. The folder is removed afterwards.
import { symlink, mkdtemp, rm, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { isRecord } from "@pi2web/shared/is-record";
import type { ServerContext } from "@pi2web/server";

/** A provider id or model id as models.json may name it; never read as an option by pi. */
export const ProviderName = z.string().trim().min(1).max(128).regex(/^[\w.@+-]+$/).refine((v) => !v.startsWith("-"));
export const ModelId = z.string().trim().min(1).max(256).regex(/^[^\s\p{Cc}]+$/u).refine((v) => !v.startsWith("-"));

const PROBE_TIMEOUT_MS = 30_000;
const BASE_ARGS = ["--no-session", "--no-tools", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-mcp", "--no-themes", "--offline"];

async function withDraftAgentDir<T>(
  ctx: ServerContext,
  providerName: string,
  provider: Record<string, unknown>,
  models: unknown[],
  work: (agentDir: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "p2w-probe-"));
  try {
    await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { [providerName]: { ...provider, models } } }), { mode: 0o600 });
    await writeFile(join(dir, "settings.json"), JSON.stringify({ retry: { enabled: false } }), { mode: 0o600 });
    for (const name of ["auth.json", "models-store.json"]) {
      const target = join(ctx.config.piAgentDir, name);
      if (await access(target).then(() => true, () => false)) await symlink(target, join(dir, name));
    }
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const firstLine = (text: string) => text.split("\n").map((l) => l.trim()).find(Boolean)?.slice(0, 300);

export interface ProbeResult {
  ok: boolean;
  latencyMs?: number;
  responseText?: string;
  error?: string;
}

/** One request to the draft's model: "Reply with OK only." */
export async function probeModel(ctx: ServerContext, providerName: string, provider: Record<string, unknown>, model: Record<string, unknown> & { id: string }): Promise<ProbeResult> {
  return withDraftAgentDir(ctx, providerName, provider, [model], async (agentDir) => {
    const startedAt = Date.now();
    const { code, stdout, stderr } = await ctx.processes.cli(["--mode", "json", "-p", ...BASE_ARGS, "--provider", providerName, "--model", model.id], {
      cwd: agentDir,
      timeoutMs: PROBE_TIMEOUT_MS,
      input: "Reply with OK only.",
      env: { PI_CODING_AGENT_DIR: agentDir },
    });
    const latencyMs = Date.now() - startedAt;
    let reply: Record<string, unknown> | undefined;
    for (const line of stdout.split("\n")) {
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (isRecord(event) && event.type === "message_end" && isRecord(event.message) && event.message.role === "assistant") reply = event.message;
    }
    if (!reply) return { ok: false, error: firstLine(stderr) ?? `pi exited with code ${code}`, latencyMs };
    // pi falls back to another model when the one asked for is unknown: that is no answer from this one.
    if (reply.model !== model.id || reply.provider !== providerName) return { ok: false, error: `Model not found: ${providerName}/${model.id}`, latencyMs };
    if (reply.stopReason === "error" || reply.stopReason === "aborted") {
      return { ok: false, error: typeof reply.errorMessage === "string" ? reply.errorMessage.slice(0, 500) : "Model returned an error", latencyMs };
    }
    const text = Array.isArray(reply.content)
      ? reply.content.flatMap((b) => (isRecord(b) && b.type === "text" && typeof b.text === "string" ? [b.text] : [])).join("")
      : "";
    return { ok: true, latencyMs, responseText: text.slice(0, 300) };
  });
}

/** The API key pi resolves for the draft provider (a literal, an environment variable, `!command`, or auth.json); undefined without one. */
export async function draftApiKey(ctx: ServerContext, providerName: string, provider: Record<string, unknown>): Promise<string | undefined> {
  return withDraftAgentDir(ctx, providerName, provider, [{ id: "__p2w_discovery__" }], async (agentDir) => {
    const { code, stdout } = await ctx.processes.cli(["auth", "print-api-key", "--provider", providerName], {
      cwd: agentDir,
      timeoutMs: PROBE_TIMEOUT_MS,
      env: { PI_CODING_AGENT_DIR: agentDir },
    });
    const key = stdout.trim();
    return code === 0 && key && !key.includes("\n") ? key : undefined;
  });
}
