// The sidebar's pins, archive, project order and names, and read times
// (GET/POST /api/sessions/ui-state). Both answer the whole state as the server
// holds it after the request.
import { normalizeSessionUiState, type SessionUiState, type SessionUiStateRequest } from "../session-ui-state-shared";
import { jsonRequest, readOkJson } from "./http";

const URL = "/api/sessions/ui-state";

async function readState(response: Response): Promise<SessionUiState> {
  const data = await readOkJson<{ state?: unknown }>(response);
  const state = data && typeof data === "object" ? normalizeSessionUiState(data.state) : null;
  if (!state) throw new Error("Invalid session UI state response");
  return state;
}

export async function readSessionUiState(): Promise<SessionUiState> {
  return readState(await fetch(URL, { cache: "no-store" }));
}

/** One change (`set`, `restore`, `pin-project`, …); answers the state after it. */
export async function changeSessionUiState(request: SessionUiStateRequest): Promise<SessionUiState> {
  return readState(await fetch(URL, jsonRequest("POST", request, { cache: "no-store" })));
}
