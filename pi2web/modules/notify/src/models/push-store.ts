// The VAPID key pair and the browsers' subscriptions, in `push.json` in
// Pi2Web's state directory (0600, replaced atomically; Pi Web kept
// `web-push.json` in pi's folder). Loaded once; the server is the only writer.
// A file that cannot be parsed is started afresh (a new key: browsers
// subscribe again on their next visit); one that cannot be read at all is an
// error, so nothing overwrites what the server may not see.
import { constants } from "node:fs";
import { mkdir, open, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { generateVapidKeys, isVapidKeyPair, type VapidKeys } from "./web-push.ts";

const FILE = "push.json";
const MAX_BYTES = 256 * 1024;
/** Devices that may receive pushes; a new one beyond this replaces the oldest (S12). */
export const MAX_SUBSCRIPTIONS = 20;

const SubscriptionSchema = z.object({
  endpoint: z.string().max(2048),
  keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
  locale: z.string().max(20),
  createdAt: z.number(),
});

const FileSchema = z.object({
  version: z.literal(1),
  vapidKeys: z.object({ publicKey: z.string().max(200), privateKey: z.string().max(100) }),
  subscriptions: z.array(SubscriptionSchema).max(MAX_SUBSCRIPTIONS),
});

export type StoredSubscription = z.infer<typeof SubscriptionSchema>;
export type PushState = z.infer<typeof FileSchema>;

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

export class PushStore {
  readonly path: string;
  private state: Promise<PushState> | undefined;
  private writing: Promise<unknown> = Promise.resolve();
  private readonly warn: (message: string) => void;

  constructor(stateDir: string, warn: (message: string) => void) {
    this.path = join(stateDir, FILE);
    this.warn = warn;
  }

  /** The state, loaded (or created) on first use. */
  read(): Promise<PushState> {
    this.state ??= this.load().catch((error: unknown) => {
      this.state = undefined;
      throw error;
    });
    return this.state;
  }

  /** Changes the state and saves it; changes run one after another. */
  async update(change: (state: PushState) => boolean): Promise<void> {
    const run = this.writing.then(async () => {
      const state = await this.read();
      if (change(state)) await this.save(state);
    });
    this.writing = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<PushState> {
    const loaded = await this.readFile();
    if (loaded) return loaded;
    const fresh: PushState = { version: 1, vapidKeys: generateVapidKeys(), subscriptions: [] };
    await this.save(fresh);
    return fresh;
  }

  private async readFile(): Promise<PushState | undefined> {
    let text: string;
    try {
      const handle = await open(this.path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > MAX_BYTES) throw new Error(`${this.path} is not a usable file`);
        text = await handle.readFile("utf8");
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (code(error) === "ENOENT") return undefined;
      throw error;
    }
    let parsed: ReturnType<typeof FileSchema.safeParse>;
    try {
      parsed = FileSchema.safeParse(JSON.parse(text));
    } catch {
      parsed = FileSchema.safeParse(undefined);
    }
    if (parsed.success && isVapidKeyPair(parsed.data.vapidKeys as VapidKeys)) return parsed.data;
    this.warn("Push: push.json could not be used; a new key was made, browsers subscribe again on their next visit.");
    return undefined;
  }

  private async save(state: PushState): Promise<void> {
    await mkdir(join(this.path, ".."), { recursive: true, mode: 0o700 });
    const temp = `${this.path}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeFile(temp, `${JSON.stringify(state)}\n`, { mode: 0o600, flag: "wx" });
      await rename(temp, this.path);
    } catch (error) {
      await unlink(temp).catch(() => undefined);
      throw error;
    }
  }
}
