// Crashes per session in the last minute: a session that keeps crashing is
// not restarted again until the window has passed.
const CRASH_WINDOW_MS = 60_000;
const MAX_CRASHES = 3;

export class CrashLog {
  private readonly crashes = new Map<string, number[]>();

  record(sessionId: string): void {
    this.crashes.set(sessionId, [...this.recent(sessionId), Date.now()]);
  }

  isLooping(sessionId: string): boolean {
    return this.recent(sessionId).length >= MAX_CRASHES;
  }

  private recent(sessionId: string): number[] {
    const now = Date.now();
    return (this.crashes.get(sessionId) ?? []).filter((t) => now - t < CRASH_WINDOW_MS);
  }
}
