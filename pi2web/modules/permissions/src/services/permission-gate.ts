// The server's half of the permission gate: the bridge of every pi asks
// before each tool call (packages/bridge/src/permissions.ts), and this
// answers from the rules; a project's rules count in its folder and its
// worktrees (T7.4/1). An asked call the user allows "in this session" is
// remembered for that chat session (the same tool with the same command or
// path), across restarts (T7.4/3, SessionAllowances); only a token this gate
// handed out for that session can add to it. pi closes a dialog on Stop without telling RPC, so each asked
// call's dialog is bound to its token as it opens, and closed on every page
// when the bridge says the call settled.
import { randomBytes } from "node:crypto";
import { BridgeError } from "@pi2web/bridge/channel";
import type { PermissionAnswer } from "@pi2web/bridge";
import type { ProcessManager, SessionProcess } from "@pi2web/server";
import type { UiRequest } from "@pi2web/pi-rpc";
import { z } from "zod";
import { callKey, decide, ProjectFolderCache, subjectOf, type PermissionRule, type PermissionStore, type SessionAllowances } from "@pi2web/permissions";

const Check = z.object({
  toolCallId: z.string().min(1).max(512),
  toolName: z.string().min(1).max(256),
  command: z.string().max(1_000_000).optional(),
  path: z.string().max(16_384).optional(),
});
const Settled = z.object({ token: z.string().regex(/^[0-9a-f]{32}$/), remember: z.boolean() });

interface Asked {
  key: string;
  title: string;
  dialogId?: string;
}

const MAX_PENDING = 64;
const SHOWN = 2_000;

const describeRule = (rule: PermissionRule | undefined): string => (rule ? (rule.pattern ? ` (${rule.tool} "${rule.pattern}")` : ` (${rule.tool})`) : "");

/** A command or path as the dialog shows it: bounded, its control characters made visible. */
function shown(subject: string): string {
  // eslint-disable-next-line no-control-regex -- the point is to find them
  const text = subject.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u001b]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
  return text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text;
}

export class PermissionGate {
  private readonly store: PermissionStore;
  private readonly processes: ProcessManager;
  private readonly home: string;
  /** Per session: the calls the user allowed for the rest of it. */
  private readonly allowances: SessionAllowances;
  /** Per process: the asked calls waiting for an answer, by token. */
  private readonly pending = new WeakMap<SessionProcess, Map<string, Asked>>();
  /** Per session folder: the folders its project rules look at. */
  private readonly folders = new ProjectFolderCache();

  constructor(store: PermissionStore, allowances: SessionAllowances, processes: ProcessManager, home: string) {
    this.store = store;
    this.allowances = allowances;
    this.processes = processes;
    this.home = home;
  }

  async check(proc: SessionProcess, raw: unknown): Promise<PermissionAnswer> {
    const parsed = Check.safeParse(raw);
    if (!parsed.success) throw new BridgeError("bad_request", "The tool call could not be checked.");
    const { toolName } = parsed.data;
    const subject = subjectOf(toolName, parsed.data);
    const { settings } = await this.store.read();
    const decision = decide(settings, { toolName, ...(subject !== undefined ? { subject } : {}) }, proc.cwd, this.home, await this.folders.get(proc.cwd));
    if (decision.action === "allow") return { action: "allow" };
    if (decision.action === "deny") {
      return { action: "deny", reason: `A Pi2Web permission rule blocks this call${describeRule(decision.rule)}. Do not try to reach the same result another way; ask the user instead.` };
    }
    const key = callKey(toolName, subject);
    if (await this.allowances.has(proc.sessionId, key)) return { action: "allow" };
    const pending = this.pending.get(proc) ?? new Map<string, Asked>();
    this.pending.set(proc, pending);
    if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value ?? "");
    const token = randomBytes(16).toString("hex");
    const title = subject === undefined ? `Allow ${toolName}?` : `Allow ${toolName}?\n\n${shown(subject)}`;
    pending.set(token, { key, title });
    return { action: "ask", title, token };
  }

  /** A dialog pi opened: the first asked call with its title and no dialog yet owns it. */
  dialogOpened(proc: SessionProcess, request: UiRequest): void {
    if (request.method !== "select") return;
    const title = (request as { title?: unknown }).title;
    for (const asked of this.pending.get(proc)?.values() ?? []) {
      if (asked.dialogId === undefined && asked.title === title) {
        asked.dialogId = request.id;
        return;
      }
    }
  }

  /** An asked call's dialog ended: closed on every page if pi closed it alone, the call remembered if allowed for the session. */
  async settled(proc: SessionProcess, raw: unknown): Promise<Record<string, never>> {
    const parsed = Settled.safeParse(raw);
    const asked = parsed.success ? this.pending.get(proc)?.get(parsed.data.token) : undefined;
    if (!parsed.success || asked === undefined) throw new BridgeError("bad_request", "No such permission dialog.");
    this.pending.get(proc)?.delete(parsed.data.token);
    if (asked.dialogId !== undefined) this.processes.dismissUi(proc, asked.dialogId);
    // A file that cannot be written still allows the call now; it is asked about again later.
    if (parsed.data.remember) await this.allowances.add(proc.sessionId, asked.key).catch(() => undefined);
    return {};
  }
}
