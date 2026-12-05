// `session-title.json` in Pi2Web's state directory: the model that names new
// sessions, or none for the session's own.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

// Names go to pi as separate arguments: never one that pi could read as an option.
export const ModelRef = z.object({
  provider: z.string().regex(/^[A-Za-z0-9][\w.@:+-]{0,99}$/),
  modelId: z.string().regex(/^[A-Za-z0-9][\w.@:/+-]{0,199}$/),
});
export type ModelRef = z.infer<typeof ModelRef>;
export const TitleSettings = z.object({ model: ModelRef.nullable() });
export type TitleSettings = z.infer<typeof TitleSettings>;

export class TitleSettingsStore {
  private readonly path: string;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(stateDir: string) {
    this.path = join(stateDir, "session-title.json");
  }

  async read(): Promise<TitleSettings> {
    try {
      const parsed = TitleSettings.safeParse(JSON.parse(await readFile(this.path, "utf8")));
      return parsed.success ? parsed.data : { model: null };
    } catch {
      return { model: null };
    }
  }

  write(settings: TitleSettings): Promise<void> {
    const run = this.queue.then(async () => {
      await mkdir(join(this.path, ".."), { recursive: true, mode: 0o700 });
      const tmp = `${this.path}.${process.pid}.tmp`;
      await writeFile(tmp, `${JSON.stringify({ version: 1, ...settings }, null, 2)}\n`, { mode: 0o600 });
      await rename(tmp, this.path);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
