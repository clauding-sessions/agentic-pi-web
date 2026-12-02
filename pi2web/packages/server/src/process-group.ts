// Pi2Web starts every external program (pi, npm, the skills CLI) in its own
// process group (`detached: true`), so stopping it also stops what it started:
// an extension's children, a tool's leftover command, npm's scripts.
import type { ChildProcess } from "node:child_process";

/** Signals the child's whole process group; the child alone when there is no group. */
export function killProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (child.pid) process.kill(-child.pid, signal);
  } catch {
    // No group (or it is gone already): signal the child itself, if still there.
    child.kill(signal);
  }
}
