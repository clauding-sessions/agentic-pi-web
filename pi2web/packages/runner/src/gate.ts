// The permission gate for the runner's sessions (T7.4's rules, PLAN §7.4):
// the bridge in each pi asks before every tool call. With approvals on (the
// default) the rules in the runner's own `tool-permissions.json` decide (the
// defaults ask before commands that destroy work); an asked call becomes pi's
// select dialog, which goes to the orchestrator like any dialog and waits
// there, also while the connection is down. With approvals off every call is
// allowed. Every decision is audited: tool and action, never the command.
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { BridgeError } from "@pi2web/bridge/channel";
import type { PermissionAnswer } from "@pi2web/bridge";
import { PermissionStore, decide, subjectOf } from "@pi2web/permissions";
import type { AuditLog } from "@pi2web/remote-tls";
import { z } from "zod";

const Check = z.object({
  toolCallId: z.string().min(1).max(512),
  toolName: z.string().min(1).max(256),
  command: z.string().max(1_000_000).optional(),
  path: z.string().max(16_384).optional(),
});
const Settled = z.object({ token: z.string().regex(/^[0-9a-f]{32}$/), remember: z.boolean() });

const MAX_PENDING = 64;
const MAX_REMEMBERED = 500;
const SHOWN = 2_000;

export interface GateSession {
  id: string;
  cwd: string;
}

function shown(subject: string): string {
  // eslint-disable-next-line no-control-regex -- the point is to find them
  const text = subject.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
  return text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text;
}

export class RunnerGate {
  private readonly store: PermissionStore;
  private readonly audit: AuditLog;
  private readonly approvals: () => boolean;
  private readonly pending = new Map<string, { session: string; key: string }>();
  private readonly remembered = new Map<string, Set<string>>();

  constructor(dir: string, audit: AuditLog, approvals: () => boolean) {
    this.store = new PermissionStore(dir);
    this.audit = audit;
    this.approvals = approvals;
  }

  async check(session: GateSession, raw: unknown): Promise<PermissionAnswer> {
    const parsed = Check.safeParse(raw);
    if (!parsed.success) throw new BridgeError("bad_request", "The tool call could not be checked.");
    const { toolName } = parsed.data;
    const record = (action: string) => this.audit.record("tool.check", { sessionId: session.id, tool: toolName.slice(0, 128), action });
    if (!this.approvals()) {
      record("allow");
      return { action: "allow" };
    }
    const subject = subjectOf(toolName, parsed.data);
    const { settings } = await this.store.read();
    const decision = decide(settings, { toolName, ...(subject !== undefined ? { subject } : {}) }, session.cwd, homedir());
    if (decision.action === "deny") {
      record("deny");
      return { action: "deny", reason: "A permission rule of the remote PC blocks this call. Do not try to reach the same result another way; ask the user instead." };
    }
    const key = `${toolName}\n${subject ?? ""}`;
    if (decision.action === "allow" || this.remembered.get(session.id)?.has(key)) {
      record("allow");
      return { action: "allow" };
    }
    if (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value ?? "");
    const token = randomBytes(16).toString("hex");
    this.pending.set(token, { session: session.id, key });
    record("ask");
    return { action: "ask", title: subject === undefined ? `Allow ${toolName}?` : `Allow ${toolName}?\n\n${shown(subject)}`, token };
  }

  settled(session: GateSession, raw: unknown): Record<string, never> {
    const parsed = Settled.safeParse(raw);
    const asked = parsed.success ? this.pending.get(parsed.data.token) : undefined;
    if (!parsed.success || asked?.session !== session.id) throw new BridgeError("bad_request", "No such permission dialog.");
    this.pending.delete(parsed.data.token);
    if (parsed.data.remember) {
      const set = this.remembered.get(session.id) ?? new Set<string>();
      if (set.size < MAX_REMEMBERED) set.add(asked.key);
      this.remembered.set(session.id, set);
    }
    return {};
  }

  forget(sessionId: string): void {
    this.remembered.delete(sessionId);
    for (const [token, asked] of this.pending) if (asked.session === sessionId) this.pending.delete(token);
  }
}
