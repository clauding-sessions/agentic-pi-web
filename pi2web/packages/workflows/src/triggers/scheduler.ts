// One timer for every time-based trigger (07 §3): it always points at the nearest
// due time; timers longer than 24 h are capped and re-armed (the limit of setTimeout).

const MAX_TIMER_MS = 24 * 60 * 60 * 1000;

interface Entry {
  owner: string;
  at: number;
  callback: () => void;
}

export class Scheduler {
  private entries: Entry[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private armedFor: number | undefined;
  private stopped = false;

  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  add(owner: string, at: Date, callback: () => void): void {
    if (this.stopped) return;
    const time = at.getTime();
    this.entries.push({ owner, at: Number.isFinite(time) ? time : this.now(), callback });
    this.entries.sort((left, right) => left.at - right.at);
    this.arm();
  }

  removeOwner(owner: string): void {
    this.entries = this.entries.filter((entry) => entry.owner !== owner && !entry.owner.startsWith(`${owner}:`));
    this.arm();
  }

  nextAt(owner?: string): number | undefined {
    const entry = owner ? this.entries.find((candidate) => candidate.owner === owner || candidate.owner.startsWith(`${owner}:`)) : this.entries[0];
    return entry?.at;
  }

  get size(): number {
    return this.entries.length;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.entries = [];
  }

  private arm(): void {
    const first = this.entries[0];
    if (!first) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = undefined;
      this.armedFor = undefined;
      return;
    }
    if (this.timer && this.armedFor === first.at) return;
    if (this.timer) clearTimeout(this.timer);
    const delay = Math.min(Math.max(first.at - this.now(), 0), MAX_TIMER_MS);
    this.armedFor = first.at;
    this.timer = setTimeout(() => this.wake(), delay);
    this.timer.unref?.();
  }

  /** Runs everything due; a late wake (sleep, clock jump) runs it too, the trigger sees how late. */
  wake(): void {
    this.timer = undefined;
    this.armedFor = undefined;
    const now = this.now();
    const due = this.entries.filter((entry) => entry.at <= now);
    this.entries = this.entries.filter((entry) => entry.at > now);
    for (const entry of due) {
      try {
        entry.callback();
      } catch (error) {
        console.error(`[pi2web:workflow] scheduled trigger ${entry.owner} failed:`, error instanceof Error ? error.message : error);
      }
    }
    this.arm();
  }
}
