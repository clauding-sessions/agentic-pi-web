// The session sandbox (T8.1): get_sandbox and set_sandbox reach the session's
// bridge (packages/bridge/src/sandbox.ts), which records the choice in the
// session and runs `bash`, `!` and the file tools under it. Turning it on is
// refused when the sandbox cannot start here; nothing is recorded then.
import { TO_BRIDGE } from "@pi2web/bridge";
import { BridgeError } from "@pi2web/bridge/channel";
import { fail, type SessionProcess } from "@pi2web/server";
import { z } from "zod";

export const SandboxChoiceSchema = z.object({ enabled: z.boolean(), network: z.boolean() });
export const GetSandboxSchema = z.object({ type: z.literal("get_sandbox") });
export const SetSandboxSchema = z.object({ type: z.literal("set_sandbox"), ...SandboxChoiceSchema.shape });

export const SandboxStatusSchema = z.object({
  enabled: z.boolean(),
  network: z.boolean(),
  state: z.enum(["off", "on", "unavailable"]),
  reason: z.string().max(500).optional(),
});
export type SandboxStatus = z.infer<typeof SandboxStatusSchema>;

const BRIDGE_WAIT_MS = 5_000;
/** The first start runs a probe in the sandbox. */
const SET_TIMEOUT_MS = 20_000;

async function bridgeOf(proc: SessionProcess) {
  const bridge = proc.bridge && (await proc.bridge.waitConnected(BRIDGE_WAIT_MS)) ? proc.bridge : undefined;
  if (!bridge) fail(503, "The sandbox needs pi's bridge, which is not connected.");
  return bridge;
}

export async function getSandbox(proc: SessionProcess): Promise<SandboxStatus> {
  return (await bridgeOf(proc)).request(TO_BRIDGE.sandboxGet, undefined, SandboxStatusSchema);
}

/** Refused during a run: a command that started outside must not be mistaken for one inside, or the other way round. */
export async function setSandbox(proc: SessionProcess, choice: z.infer<typeof SandboxChoiceSchema>): Promise<SandboxStatus> {
  if (proc.running || proc.compacting) fail(409, "Wait for the current response to finish before changing the sandbox.");
  try {
    return await (await bridgeOf(proc)).request(TO_BRIDGE.sandboxSet, choice, SandboxStatusSchema, SET_TIMEOUT_MS);
  } catch (error) {
    // The bridge's refusals are short texts of its own (packages/sandbox), meant for the user.
    if (error instanceof BridgeError && ["refused", "unavailable", "bad_request"].includes(error.code)) fail(409, error.message);
    throw error;
  }
}
