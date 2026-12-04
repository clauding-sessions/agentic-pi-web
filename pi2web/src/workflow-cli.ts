// `pi2web workflows backup <folder> [--no-binary]` and `pi2web workflows
// rotate-key [--new-key <key>]` (Pi Web's bin/pi-web-workflows.js, 12 §3,
// §8.5) on the workflow data in Pi2Web's state folder. They work with the
// server stopped; a running server keeps the old key in memory.
import { parseArgs } from "node:util";
import { offlineBackup, rotateCredentialKey } from "@pi2web/workflows";

const USAGE = "Usage: pi2web workflows backup <folder> [--no-binary] | pi2web workflows rotate-key [--new-key <key>]";

export function runWorkflowsCommand(args: string[], stateDir: string, io: { out(text: string): void; err(text: string): void }, env: NodeJS.ProcessEnv): number {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch {
    io.err(USAGE);
    return 2;
  }
  const [action, target, extra] = parsed.positionals;
  try {
    if (action === "backup" && target && !extra && parsed.values["new-key"] === undefined) {
      offlineBackup(target, { dir: stateDir, binary: parsed.values["no-binary"] !== true, log: io.out });
      return 0;
    }
    if (action === "rotate-key" && !target && parsed.values["no-binary"] === undefined) {
      rotateCredentialKey({ dir: stateDir, env, ...(parsed.values["new-key"] !== undefined ? { newKey: parsed.values["new-key"] } : {}), log: io.out });
      io.out("Restart Pi2Web if it is running: it keeps the old key in memory.");
      return 0;
    }
  } catch (error) {
    // The engine's refusals are for the user ("… is not empty", "No current credential key …").
    io.err(error instanceof Error ? error.message : "The command failed");
    return 1;
  }
  io.err(USAGE);
  return 2;
}

function parse(args: string[]) {
  return parseArgs({ args, allowPositionals: true, strict: true, options: { "no-binary": { type: "boolean" }, "new-key": { type: "string" } } });
}
