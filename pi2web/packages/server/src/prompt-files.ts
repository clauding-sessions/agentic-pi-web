// Prompt texts for pi's `--system-prompt` / `--append-system-prompt`. pi reads
// such a value as a file when a file of that name exists, and as text
// otherwise, so a text could be taken for a path. Passing a file Pi2Web wrote
// leaves no doubt. pi reads the files again on /reload: they stay until the
// process ends, in a private folder (0700) of their own.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface PromptFiles {
  args: string[];
  remove(): void;
}

export function writePromptFiles(systemPrompt: string | undefined, appendSystemPrompt: readonly string[] = []): PromptFiles {
  if (systemPrompt === undefined && appendSystemPrompt.length === 0) return { args: [], remove: () => undefined };
  const dir = mkdtempSync(join(tmpdir(), "p2w-prompt-"));
  const args: string[] = [];
  const write = (name: string, text: string) => {
    const file = join(dir, name);
    writeFileSync(file, text, { mode: 0o600, flag: "wx" });
    return file;
  };
  try {
    if (systemPrompt !== undefined) args.push("--system-prompt", write("system.md", systemPrompt));
    appendSystemPrompt.forEach((text, i) => args.push("--append-system-prompt", write(`append-${i}.md`, text)));
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  return { args, remove: () => rmSync(dir, { recursive: true, force: true }) };
}
