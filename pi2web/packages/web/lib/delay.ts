/** Resolves after `ms` milliseconds: the pause between two polls or retries. */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
