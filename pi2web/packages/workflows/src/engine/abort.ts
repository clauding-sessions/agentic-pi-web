// Aborting a run: the engine's abort reason, waits that end on abort, and the grace
// a node gets to react to an abort before the engine stops waiting for it (02 §8).
import { WorkflowError } from "../errors.ts";

/** Thrown inside the engine when a wait or a node ends because the run was aborted. */
export class AbortedByEngine extends Error {
  readonly reason: WorkflowError;

  constructor(reason: WorkflowError) {
    super(reason.message);
    this.reason = reason;
  }
}

/** Why the run was aborted: the reason given to abort(), or a plain cancel. */
export function abortReason(signal: AbortSignal): WorkflowError {
  const reason: unknown = signal.reason;
  if (reason instanceof WorkflowError) return reason;
  return new WorkflowError("canceled", "The execution was canceled");
}

/** Waits `ms`, or rejects with AbortedByEngine as soon as the run is aborted. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new AbortedByEngine(abortReason(signal)));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AbortedByEngine(abortReason(signal)));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** How long a node may take to react to an abort, and what to log when it does not. */
export interface AbortGrace {
  signal: AbortSignal;
  graceMs: number;
  onIgnored: () => void;
}

/** Waits for a node, but no longer than the abort grace after an abort. */
export function withAbortGrace<T>(promise: Promise<T>, grace: AbortGrace): Promise<T> {
  const { signal } = grace;
  return new Promise<T>((resolve, reject) => {
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      graceTimer = setTimeout(() => {
        grace.onIgnored();
        reject(new AbortedByEngine(abortReason(signal)));
      }, grace.graceMs);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        if (graceTimer) clearTimeout(graceTimer);
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) reject(new AbortedByEngine(abortReason(signal)));
        else resolve(value);
      },
      (error: unknown) => {
        if (graceTimer) clearTimeout(graceTimer);
        signal.removeEventListener("abort", onAbort);
        reject(signal.aborted ? new AbortedByEngine(abortReason(signal)) : error);
      },
    );
  });
}
