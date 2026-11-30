// [agentic-fork] Provider rate limits (Settings › Workflows `providerRateLimits`, 06 §7 step 2): a
// sliding window per provider over the prompts that workflow agents send. A prompt waits for a free
// slot (abortable); chat sessions are not counted. One prompt can make several model requests
// (tool loops), so the limit is per agent turn, not per HTTP request.

import { WorkflowError } from "../errors";

const WINDOW_MS = 60_000;
const KEY = Symbol.for("pi-web.workflowProviderWindows");

function windows(): Map<string, number[]> {
  const scope = globalThis as Record<symbol, Map<string, number[]> | undefined>;
  return (scope[KEY] ??= new Map());
}

/** Milliseconds until a prompt to `provider` may go out under `perMinute` (0 = now; records it). */
export function takeProviderSlot(provider: string, perMinute: number, now = Date.now()): number {
  if (!(perMinute > 0)) return 0;
  const list = (windows().get(provider) ?? []).filter((time) => now - time < WINDOW_MS);
  if (list.length < perMinute) {
    list.push(now);
    windows().set(provider, list);
    return 0;
  }
  windows().set(provider, list);
  return Math.max(1, WINDOW_MS - (now - list[0]));
}

export async function waitForProviderSlot(provider: string, perMinute: number | undefined, signal: AbortSignal): Promise<number> {
  if (!perMinute) return 0;
  let waited = 0;
  for (;;) {
    const wait = takeProviderSlot(provider, perMinute);
    if (wait === 0) return waited;
    if (signal.aborted) throw new WorkflowError("canceled", "The execution was canceled");
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, Math.min(wait, 5_000));
      const onAbort = () => {
        clearTimeout(timer);
        reject(new WorkflowError("canceled", "The execution was canceled"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
    waited += Math.min(wait, 5_000);
  }
}

export function resetProviderWindowsForTests(): void {
  windows().clear();
}
