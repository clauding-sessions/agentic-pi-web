// A new session's automatic title (decided with the user, 2026-12-01): when
// its first message arrives, a one-off pi run (no session, no tools, skills,
// context files or MCP; extensions on, so their models work) names it from
// that message, with the title model of the settings or else the session's own.
// The title is set through the session's pi, and never over a name already
// there: once the user renames it, theirs holds. Failures only log.
// A session on a remote PC (T12.4) is named on its PC by its own model, inside
// its pi (T12.8/1): its text never goes to the orchestrator's providers. A
// delegated one is named after its task already.
import type { ServerContext, SessionProcess } from "@pi2web/server";
import type { SessionCatalog } from "@pi2web/session-files";
import { isRecord } from "@pi2web/shared/is-record";
import { ModelRef, type TitleSettingsStore } from "../models/title-settings-store.ts";
import { renameSession } from "./rename.ts";
import { answerText, messageText, parseGeneratedTitle, titleInput, TITLE_SYSTEM_PROMPT } from "@pi2web/shared/session-title";

const TITLE_TIMEOUT_MS = 90_000;
/** Title runs at once; a session started while all are busy keeps no title. */
const MAX_CONCURRENT = 4;

/** The model pi runs the session with, as `get_state` names it. */
async function sessionModel(proc: SessionProcess): Promise<ModelRef | undefined> {
  const state = await proc.client.request({ type: "get_state" }, { timeoutMs: 10_000 });
  const model = isRecord(state) && isRecord(state.model) ? state.model : undefined;
  const parsed = ModelRef.safeParse({ provider: model?.provider, modelId: model?.id });
  return parsed.success ? parsed.data : undefined;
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

  // On its PC: the runner asks the session's pi; the rename goes through the session's pi as well.
  const nameRemote = async (sessionId: string, firstMessage: string) => {
    if (active >= MAX_CONCURRENT || !ctx.remote) return;
    active++;
    try {
      const title = await ctx.remote.title(sessionId, firstMessage);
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
    if (!proc.created) return;
    const off = proc.client.onEvent((event) => {
      if (event.type !== "message_end" || !isRecord(event.message) || event.message.role !== "user") return;
      off();
      const text = messageText(event.message.content);
      if (!text) return;
      void (proc.remote ? nameRemote(proc.sessionId, text) : name(proc, proc.sessionId, text));
    });
  });
}
