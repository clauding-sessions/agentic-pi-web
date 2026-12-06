// A run's progress saved while it runs (the workflow setting saveExecutionProgress): after
// each node, at most every PROGRESS_THROTTLE_MS; the latest state wins.
import type { RunData } from "../types.ts";
import type { StackEntry, WaitingEntry } from "./run-types.ts";

const PROGRESS_THROTTLE_MS = 250;

export interface RunProgress {
  runData: RunData;
  stack: { stack: StackEntry[]; waiting: WaitingEntry[] };
}

export class ProgressWriter {
  private readonly executionId: string;
  private readonly save: (progress: RunProgress) => void;
  private lastWrite = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private latest: RunProgress | undefined;

  constructor(executionId: string, save: (progress: RunProgress) => void) {
    this.executionId = executionId;
    this.save = save;
  }

  /** Records the state after a node; writes it now or once the throttle allows. */
  note(progress: RunProgress): void {
    this.latest = progress;
    const wait = PROGRESS_THROTTLE_MS - (Date.now() - this.lastWrite);
    if (wait <= 0) this.write();
    else this.timer ??= setTimeout(() => this.write(), wait);
  }

  /** Drops a pending write: the run ended and saves its final state itself. */
  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private write(): void {
    this.timer = undefined;
    if (!this.latest) return;
    try {
      this.save(this.latest);
      this.lastWrite = Date.now();
    } catch (error) {
      console.error(`[pi2web:workflow] exec=${this.executionId} progress write failed:`, error instanceof Error ? error.message : error);
    }
  }
}
