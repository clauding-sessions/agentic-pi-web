// Crashes per session within the last minute: a session whose pi keeps
// crashing is not restarted again and again.
const WINDOW_MS = 60_000;
const MAX_CRASHES = 3;

export class CrashLog {
  private readonly crashes = new Map<string, number[]>();

  record(sessionId: string, now = Date.now()): void {
    // Forget sessions whose crashes all left the window, so the map stays small.
    for (const [id, times] of this.crashes) if (times.every((t) => now - t >= WINDOW_MS)) this.crashes.delete(id);
    this.crashes.set(sessionId, [...this.recent(sessionId, now), now]);
  }

  isLooping(sessionId: string, now = Date.now()): boolean {
    return this.recent(sessionId, now).length >= MAX_CRASHES;
  }

  private recent(sessionId: string, now: number): number[] {
    return (this.crashes.get(sessionId) ?? []).filter((t) => now - t < WINDOW_MS);
  }
}
