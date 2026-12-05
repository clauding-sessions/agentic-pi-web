// Settings › General: built-in tools (PowerShell, Code mode), pi's notices,
// pi's queue modes for messages sent while a run is going, the model that
// names new sessions, and the HTTP proxy.
import type { HttpProxySettingsResponse, ToolSettingsResponse } from "../api-types";
import type { NoticeSettingKey, NoticeSettings } from "@pi2web/shared/transcript-notices";
import { ensureOk, jsonRequest, readAnswer, readJsonOrThrow } from "./http";

export type QueueMode = "one-at-a-time" | "all";
export type QueueModes = { steeringMode: QueueMode; followUpMode: QueueMode };

export async function readToolSettings(): Promise<ToolSettingsResponse> {
  return readJsonOrThrow<ToolSettingsResponse>(await fetch("/api/tools/settings"));
}

export async function saveToolSettings(edit: Record<string, unknown>): Promise<ToolSettingsResponse> {
  return readJsonOrThrow<ToolSettingsResponse>(await fetch("/api/tools/settings", jsonRequest("PUT", edit)));
}

export async function readNotices(): Promise<NoticeSettings> {
  return (await readJsonOrThrow<{ notices: NoticeSettings }>(await fetch("/api/notices"))).notices;
}

export async function setNoticeShown(key: NoticeSettingKey, shown: boolean): Promise<NoticeSettings> {
  return (await readJsonOrThrow<{ notices: NoticeSettings }>(await fetch("/api/notices", jsonRequest("PUT", { key, shown })))).notices;
}

export async function readQueueModes(): Promise<QueueModes> {
  return readJsonOrThrow<QueueModes>(await fetch("/api/queue-modes"));
}

/** Applied to the open sessions too. */
export async function setQueueMode(key: keyof QueueModes, mode: QueueMode): Promise<QueueModes> {
  return readJsonOrThrow<QueueModes>(await fetch("/api/queue-modes", jsonRequest("PUT", { [key]: mode })));
}

/** The model that names a new session from its first message. */
export type TitleModel = { provider: string; modelId: string };

/** The chosen title model; null: the session's own model names it. */
export async function readTitleModel(): Promise<TitleModel | null> {
  return (await readJsonOrThrow<{ model: TitleModel | null }>(await fetch("/api/sessions/title-settings"))).model ?? null;
}

export async function saveTitleModel(model: TitleModel | null): Promise<void> {
  await ensureOk(await fetch("/api/sessions/title-settings", jsonRequest("PUT", { model })));
}

export async function readHttpProxy(): Promise<HttpProxySettingsResponse> {
  return readJsonOrThrow<HttpProxySettingsResponse>(await fetch("/api/http-proxy"));
}

/** Saves and applies the proxy; a refused address says why in `reason`. */
export async function saveHttpProxy(
  update: { enabled: false } | { enabled: true; httpProxy: string },
): Promise<{ ok: true; settings: HttpProxySettingsResponse } | { ok: false; reason?: string }> {
  const { ok, data } = await readAnswer<HttpProxySettingsResponse & { reason?: string }>(await fetch("/api/http-proxy", jsonRequest("PUT", update)));
  return ok && !data.error ? { ok: true, settings: data as HttpProxySettingsResponse } : { ok: false, reason: data.reason };
}
