// One control request to a paired PC for the orchestrator's UI, answered or
// refused the way the local routes answer: a PC away is 503, a runner too old
// for the method 409, its refusals ("Access denied", "Not found") with the
// matching status, a timeout naming the PC.
import { methodAvailable, type Method, type MethodParams, type MethodResult } from "@pi2web/remote-protocol";
import { ServiceError } from "@pi2web/server";
import type { RemoteConnections } from "./connections.ts";
import { RemoteRequestError } from "./device-control.ts";

/** A paired device and the path on it. */
export interface RemoteTarget {
  deviceId: string;
  name: string;
  path: string;
}

export const REQUEST_TIMEOUT_MS = 30_000;

export async function askDevice<M extends Method>(connections: RemoteConnections, device: RemoteTarget, method: M, params: MethodParams<M>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<MethodResult<M>> {
  const control = connections.control(device.deviceId);
  if (!control.online) throw new ServiceError("unavailable", `${device.name} is not connected.`);
  if (!methodAvailable(method, control.minor)) throw new ServiceError("conflict", `The runner on ${device.name} is too old for this; update it.`);
  try {
    return await control.request(method, params, timeoutMs);
  } catch (error) {
    if (!(error instanceof RemoteRequestError)) throw error;
    if (error.code === "timeout") throw new ServiceError("upstream", `${device.name} did not answer in time.`);
    const kind =
      error.code === "not_found" ? "not_found" : error.code === "not_allowed" ? "forbidden" : error.code === "invalid_params" ? "invalid" : error.code === "conflict" ? "conflict" : "upstream";
    throw new ServiceError(kind, error.message);
  }
}
