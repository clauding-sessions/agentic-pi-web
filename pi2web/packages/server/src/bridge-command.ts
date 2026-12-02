// Work only an extension command may do (pi hands `navigateTree` and other
// session controls to command handlers alone), run through the bridge's
// hidden command (packages/bridge/src/command.ts): the server sends pi a
// `prompt` with the command and a fresh nonce; the handler fetches the job
// for that nonce (`command_job`) and reports how it went (`command_done`).
// A nonce is valid once, for the one slot it was issued to.
import { randomBytes } from "node:crypto";
import { BridgeError } from "@pi2web/bridge";
import type { BridgeMethod, BridgeSlot } from "./bridge-hub.ts";

interface Job {
  slot: BridgeSlot;
  op: string;
  params: Record<string, unknown>;
  fetched: boolean;
}

/** Sends `message` as an RPC prompt to the slot's pi and answers pi's response data. */
export type PromptPi = (message: string) => Promise<unknown>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export class BridgeCommands {
  private readonly jobs = new Map<string, Job>();

  constructor(handle: (method: string, handler: BridgeMethod) => void) {
    handle("command_job", (slot, params) => {
      const nonce = isRecord(params) && typeof params.nonce === "string" ? params.nonce : "";
      const job = this.jobs.get(nonce);
      if (!job || job.slot !== slot || job.fetched) throw new BridgeError("Unknown job.");
      job.fetched = true;
      return { op: job.op, params: job.params };
    });
  }

  /**
   * Runs `op` in the slot's pi inside its bridge command; resolves with the
   * job's result, rejects with pi's refusal as a BridgeError. `timeoutMs` 0
   * waits as long as pi works (an extension may ask the user first).
   */
  async run(slot: BridgeSlot, prompt: PromptPi, op: string, params: Record<string, unknown>, timeoutMs = 0): Promise<unknown> {
    const name = slot.session?.command;
    if (!slot.connected || !name || !/^[\w.:-]{1,100}$/.test(name)) throw new BridgeError("The bridge is not ready in this session.");
    const nonce = randomBytes(24).toString("base64url");
    this.jobs.set(nonce, { slot, op, params, fetched: false });
    let off = () => {};
    let timer: NodeJS.Timeout | undefined;
    const done = new Promise<unknown>((resolve, reject) => {
      off = slot.onNote((event, data) => {
        if (event !== "command_done" || !isRecord(data) || data.nonce !== nonce) return;
        if (typeof data.error === "string") reject(new BridgeError(data.error.slice(0, 300)));
        else resolve(data.result);
      });
      if (timeoutMs > 0) timer = setTimeout(() => reject(new BridgeError("pi did not finish in time.")), timeoutMs);
    });
    done.catch(() => {});
    try {
      const answer = await prompt(`/${name} ${nonce}`);
      // Anything but "handled" would mean pi took the text for the model: never wait for that.
      if (!isRecord(answer) || answer.disposition !== "handled") throw new BridgeError("pi did not run the bridge command.");
      return await done;
    } finally {
      clearTimeout(timer);
      off();
      this.jobs.delete(nonce);
    }
  }
}
