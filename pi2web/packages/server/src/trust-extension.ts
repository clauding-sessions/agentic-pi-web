// Loaded only into the one-off pi that saves a trust decision
// (pi-once.ts, `trustPiProject`): it answers pi's `project_trust` event for
// the folder pi runs in with "yes, remember", so pi itself writes trust.json
// under its own lock. Nothing else is loaded into that pi.
import { realpathSync } from "node:fs";

interface TrustEvent {
  cwd: string;
}
interface Pi {
  on(event: "project_trust", handler: (event: TrustEvent) => { trusted: "yes" | "undecided"; remember?: boolean }): void;
}

const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

export default function trustThisFolder(pi: Pi): void {
  pi.on("project_trust", (event) => (real(event.cwd) === real(process.cwd()) ? { trusted: "yes", remember: true } : { trusted: "undecided" }));
}
