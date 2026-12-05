// Prompts parked while a compaction runs. pi refuses a prompt then ("Cannot
// submit a prompt while compaction is in progress"); pi's TUI keeps it and
// sends it when the compaction ends, and so did Pi Web. The page sees them as
// queue rows, merged into pi's own queue, and gets them back on Recall or Stop.
import { RpcCommandError, type RpcCommand } from "@pi2web/pi-rpc";

export interface QueueTexts {
  steering: string[];
  followUp: string[];
}

/** What Recall and Stop give back to the composer. */
export interface Recalled extends QueueTexts {
  images?: { data: string; mimeType: string }[];
}

export interface ParkedPrompt {
  command: RpcCommand;
  /** Taken out for sending; a refusal puts it back. */
  delivering: boolean;
}

/** pi's refusal of a prompt while it compacts. */
export function isCompactionBusy(error: unknown): boolean {
  return error instanceof RpcCommandError && /compaction is in progress/i.test(error.message);
}

const text = (command: RpcCommand) => (typeof command.message === "string" ? command.message : "");

export class ParkedPrompts {
  private entries: ParkedPrompt[] = [];
  /** pi's queue as its last queue_update gave it. */
  private piQueue: QueueTexts = { steering: [], followUp: [] };

  get size(): number {
    return this.entries.length;
  }

  park(command: RpcCommand): ParkedPrompt {
    const entry = { command, delivering: false };
    this.entries.push(entry);
    return entry;
  }

  /** The entries to send now, oldest first; each stays listed until `delivered`. */
  takeForDelivery(): ParkedPrompt[] {
    const due = this.entries.filter((e) => !e.delivering);
    for (const entry of due) entry.delivering = true;
    return due;
  }

  /** Whether the entry was still parked (not recalled meanwhile). */
  isParked(entry: ParkedPrompt): boolean {
    return this.entries.includes(entry);
  }

  delivered(entry: ParkedPrompt): void {
    this.entries = this.entries.filter((e) => e !== entry);
  }

  /** Every parked prompt, back to the composer; `plain` says whether one waited for prompt_done. */
  recall(): { recalled: Recalled; plain: boolean } {
    const entries = this.entries;
    this.entries = [];
    const recalled: Recalled = { steering: [], followUp: [] };
    for (const { command } of entries) {
      (command.streamingBehavior === "followUp" ? recalled.followUp : recalled.steering).push(text(command));
    }
    const images: { data: string; mimeType: string }[] = [];
    for (const { command } of entries) {
      for (const image of Array.isArray(command.images) ? (command.images as unknown[]) : []) {
        const { data, mimeType } = (image ?? {}) as { data?: unknown; mimeType?: unknown };
        if (typeof data === "string" && typeof mimeType === "string") images.push({ data, mimeType });
      }
    }
    if (images.length > 0) recalled.images = images;
    return { recalled, plain: entries.some(({ command }) => command.streamingBehavior === undefined) };
  }

  notePiQueue(queue: Record<string, unknown>): void {
    const strings = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
    this.piQueue = { steering: strings(queue.steering), followUp: strings(queue.followUp) };
  }

  /** pi's queue plus the parked prompts, as the TUI's `getAllQueuedMessages()`. */
  merged(): QueueTexts {
    const steering = [...this.piQueue.steering];
    const followUp = [...this.piQueue.followUp];
    for (const { command } of this.entries) (command.streamingBehavior === "followUp" ? followUp : steering).push(text(command));
    return { steering, followUp };
  }
}

/** Two recalls in one answer; null when both are empty, as the UI expects. */
export function mergeRecalled(a: Partial<Recalled> | null | undefined, b: Recalled): Recalled | null {
  const steering = [...(a?.steering ?? []), ...b.steering];
  const followUp = [...(a?.followUp ?? []), ...b.followUp];
  if (steering.length === 0 && followUp.length === 0) return null;
  return { steering, followUp, ...(b.images ? { images: b.images } : {}) };
}
