// Settings › General: built-in tools (PowerShell, Code mode), pi's notices,
// and pi's queue modes for messages sent while a run is going.
import type { ToolSettingsResponse } from "../api-types";
import type { NoticeSettingKey, NoticeSettings } from "../transcript-notices";
import { jsonRequest, readJsonOrThrow } from "./http";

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
