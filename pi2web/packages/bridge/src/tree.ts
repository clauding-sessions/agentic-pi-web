// Moving pi's leaf inside a session (T7.2): `ctx.navigateTree()` exists only
// in an extension command's context, so the bridge registers a command for it.
// The server arms a navigation over the channel, gets a one-time nonce, sends
// the command with that nonce as an RPC prompt, then collects the outcome.
// The command alone, typed in a composer, finds no navigation and does nothing.
import { randomBytes } from "node:crypto";
import { shortError } from "./channel.ts";
import type { TreeNavigation, TreeOutcome } from "./protocol.ts";

/** The bridge's command; Pi2Web hides it from command lists. */
export const TREE_COMMAND = "p2w-navigate-tree";
export const TREE_JOB_TTL_MS = 60_000;
const MAX_JOBS = 8;
const NONCE = /^[0-9a-f]{32}$/;

/** The part of pi's ExtensionCommandContext the command uses. */
export interface TreeCommandContext {
  navigateTree(targetId: string, options?: Omit<TreeNavigation, "targetId">): Promise<{ cancelled: boolean }>;
}

interface Job {
  navigation: TreeNavigation;
  expires: number;
  outcome?: TreeOutcome;
}

export class TreeJobs {
  private readonly jobs = new Map<string, Job>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Keeps the navigation until its command runs; answers the command's argument. */
  arm(navigation: TreeNavigation): string {
    this.sweep();
    if (this.jobs.size >= MAX_JOBS) throw new Error("Too many tree navigations at once.");
    const nonce = randomBytes(16).toString("hex");
    this.jobs.set(nonce, { navigation, expires: this.now() + TREE_JOB_TTL_MS });
    return nonce;
  }

  /** The command: runs the armed navigation once, keeping its outcome for `outcome()`. */
  async run(args: string, ctx: TreeCommandContext): Promise<void> {
    const nonce = args.trim();
    const job = NONCE.test(nonce) ? this.jobs.get(nonce) : undefined;
    if (!job || job.outcome || job.expires < this.now()) return;
    job.outcome = { error: "The navigation is running." };
    const { targetId, ...options } = job.navigation;
    try {
      const { cancelled } = await ctx.navigateTree(targetId, options);
      job.outcome = { cancelled };
    } catch (error) {
      job.outcome = { error: shortError(error) };
    }
    job.expires = this.now() + TREE_JOB_TTL_MS;
  }

  /** The outcome of a navigation whose command has returned; forgotten once read. */
  outcome(nonce: string): TreeOutcome {
    const job = this.jobs.get(nonce);
    this.jobs.delete(nonce);
    return job?.outcome ?? { error: "pi did not run the navigation." };
  }

  private sweep(): void {
    const now = this.now();
    for (const [nonce, job] of this.jobs) if (job.expires < now) this.jobs.delete(nonce);
  }
}
