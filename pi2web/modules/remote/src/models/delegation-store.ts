// The open delegations (T12.5/5): every `remote_task` run whose result has not
// reached the session that delegated it yet, in `delegations.json` beside the
// device list. A run is written down once its session exists on the PC and
// struck off once its result was answered or reported, so after an orchestrator
// restart the runs still open are followed again and report as a message.
import { join } from "node:path";
import { readJsonFile, writeJsonFile } from "@pi2web/remote-tls";
import { z } from "zod";

const Text = (max: number) => z.string().min(1).max(max);

const DelegationSchema = z.strictObject({
  /** The remote session (orchestrator id) the task runs in. */
  sessionId: Text(300),
  parentSessionId: Text(300),
  parentFile: Text(4096),
  parentCwd: Text(4096),
  /** The PC's name and the folder, for the report's text. */
  pc: Text(200),
  folder: z.string().max(4096).optional(),
  description: z.string().max(500),
  startedAt: z.iso.datetime(),
});
const FileSchema = z.strictObject({ version: z.literal(1), delegations: z.array(DelegationSchema).max(1000) });

export type OpenDelegation = z.infer<typeof DelegationSchema>;

export class DelegationStore {
  private readonly file: string;

  constructor(dir: string) {
    this.file = join(dir, "delegations.json");
  }

  /** A damaged file counts as empty: those runs stay in the sidebar, only their reports are lost. */
  list(): OpenDelegation[] {
    try {
      return readJsonFile(this.file, FileSchema)?.delegations ?? [];
    } catch {
      return [];
    }
  }

  add(delegation: OpenDelegation): void {
    const others = this.list().filter((d) => d.sessionId !== delegation.sessionId);
    writeJsonFile(this.file, { version: 1, delegations: [...others, DelegationSchema.parse(delegation)].slice(-1000) });
  }

  remove(sessionId: string): void {
    const all = this.list();
    const kept = all.filter((d) => d.sessionId !== sessionId);
    if (kept.length !== all.length) writeJsonFile(this.file, { version: 1, delegations: kept });
  }
}
