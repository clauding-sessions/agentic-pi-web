// A new session's automatic title (decided with the user, 2026-12-01): when
// its first message arrives, a one-off pi run (no session, no tools, skills,
// context files or MCP; extensions on, so their models work) names it from
// that message, with the title model of the settings or else the session's own.
// The title is set through the session's pi, and never over a name already
// there: once the user renames it, theirs holds. Failures only log.
// A session on a remote PC (T12.4) gets none: the one-off run would need the
// PC's folder and model here (T12.8/1); a delegated one is named after its task.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { readJson, type App, type ServerContext, type SessionProcess } from "@pi2web/server";
import type { SessionCatalog } from "@pi2web/session-files";
import { renameSession } from "./rename.ts";
import { answerText, messageText, parseGeneratedTitle, titleInput, TITLE_SYSTEM_PROMPT } from "./title-text.ts";

const TITLE_TIMEOUT_MS = 90_000;
/** Title runs at once; a session started while all are busy keeps no title. */
const MAX_CONCURRENT = 4;

// Names go to pi as separate arguments: never one that pi could read as an option.
export const ModelRef = z.object({
  provider: z.string().regex(/^[A-Za-z0-9][\w.@:+-]{0,99}$/),
  modelId: z.string().regex(/^[A-Za-z0-9][\w.@:/+-]{0,199}$/),
});
export type ModelRef = z.infer<typeof ModelRef>;
const TitleSettings = z.object({ model: ModelRef.nullable() });
type TitleSettings = z.infer<typeof TitleSettings>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `session-title.json` in Pi2Web's state directory: the title model, or none for the session's own. */
export class TitleSettingsStore {
  private readonly path: string;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(stateDir: string) {
    this.path = join(stateDir, "session-title.json");
  }

  async read(): Promise<TitleSettings> {
    try {
      const parsed = TitleSettings.safeParse(JSON.parse(await readFile(this.path, "utf8")));
      return parsed.success ? parsed.data : { model: null };
    } catch {
      return { model: null };
    }
  }

  write(settings: TitleSettings): Promise<void> {
    const run = this.queue.then(async () => {
      await mkdir(join(this.path, ".."), { recursive: true, mode: 0o700 });
      const tmp = `${this.path}.${process.pid}.tmp`;
      await writeFile(tmp, `${JSON.stringify({ version: 1, ...settings }, null, 2)}\n`, { mode: 0o600 });
      await rename(tmp, this.path);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}

/** The model pi runs the session with, as `get_state` names it. */
async function sessionModel(proc: SessionProcess): Promise<ModelRef | undefined> {
  const state = await proc.client.request({ type: "get_state" }, { timeoutMs: 10_000 });
  const model = isRecord(state) && isRecord(state.model) ? state.model : undefined;
  const parsed = ModelRef.safeParse({ provider: model?.provider, modelId: model?.id });
  return parsed.success ? parsed.data : undefined;
}

export function titleRoutes(app: App, settings: TitleSettingsStore): void {
  app.get("/api/sessions/title-settings", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await settings.read());
  });
  app.put("/api/sessions/title-settings", async (c) => {
    const next = await readJson(c, TitleSettings);
    await settings.write(next);
    return c.json(next);
  });
}

/** Names every new session from its first message (see the top of this file). */
export function autoTitle(ctx: ServerContext, catalog: SessionCatalog, settings: TitleSettingsStore): void {
  let active = 0;

  // The id from when the message came: a fork or clone may move the process to another session meanwhile.
  const name = async (proc: SessionProcess, sessionId: string, firstMessage: string) => {
    if (active >= MAX_CONCURRENT) return;
    active++;
    try {
      const model = (await settings.read()).model ?? (await sessionModel(proc));
      if (!model) return;
      const args = [
        "--no-session", "--no-tools", "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-mcp",
        "--system-prompt", TITLE_SYSTEM_PROMPT, "--provider", model.provider, "--model", model.modelId, "--thinking", "off",
      ];
      const { events } = await ctx.processes.runOnce(args, titleInput(firstMessage), { cwd: proc.cwd, timeoutMs: TITLE_TIMEOUT_MS });
      const answer = answerText(events);
      const title = answer === undefined ? undefined : parseGeneratedTitle(answer);
      if (!title) {
        ctx.log.warn(`No title for session ${sessionId}: the model gave no usable answer.`);
        return;
      }
      if (await renameSession(ctx, sessionId, title, { automatic: true })) catalog.invalidate();
    } catch (error) {
      ctx.log.warn(`No title for session ${sessionId}: ${error instanceof Error ? error.message : "failed"}.`);
    } finally {
      active--;
    }
  };

  ctx.processes.onStart((proc) => {
    if (!proc.created || proc.remote) return;
    const off = proc.client.onEvent((event) => {
      if (event.type !== "message_end" || !isRecord(event.message) || event.message.role !== "user") return;
      off();
      const text = messageText(event.message.content);
      if (text) void name(proc, proc.sessionId, text);
    });
  });
}
