import { enLocale } from "./messages/en";
import { zhCNLocale } from "./messages/zh-CN";
import { zhTWLocale } from "./messages/zh-TW";
import { deLocale } from "./messages/de"; // [agentic-fork]
import type { Locale, LocalePlugin } from "./types";
// [agentic-fork] The workflow area keeps its texts beside its code; they join each locale here.
import { workflowMessagesEn } from "../workflows/client/messages/en";
import { workflowMessagesZhCN } from "../workflows/client/messages/zh-CN";
import { workflowMessagesZhTW } from "../workflows/client/messages/zh-TW";
import { workflowMessagesDe } from "../workflows/client/messages/de";

const withMessages = (plugin: LocalePlugin, extra: Record<string, string>): LocalePlugin => ({ ...plugin, messages: { ...plugin.messages, ...extra } }); // [agentic-fork]
const localePlugins: LocalePlugin[] = [
  withMessages(enLocale, workflowMessagesEn),
  withMessages(zhCNLocale, workflowMessagesZhCN),
  withMessages(zhTWLocale, workflowMessagesZhTW),
  withMessages(deLocale, workflowMessagesDe),
]; // [agentic-fork]

/** The registered language pack with this id, if any. */
export function getLocalePlugin(id: string): LocalePlugin | undefined {
  return localePlugins.find((plugin) => plugin.id === id);
}

/** The ids of the registered languages, in a stable order. */
export function getSupportedLocales(): string[] {
  return localePlugins.map((plugin) => plugin.id);
}

/** The first of the browser's languages (in its order of preference) that Pi2Web ships; else English. */
export function resolveBrowserLocale(languages: readonly string[]): Locale {
  for (const language of languages) {
    const normalized = language.toLowerCase();
    if (normalized === "en" || normalized.startsWith("en-")) return "en";
    if (normalized === "de" || normalized.startsWith("de-")) return "de"; // [agentic-fork]
    if (normalized === "zh" || normalized === "zh-cn" || normalized.startsWith("zh-cn-")
      || normalized === "zh-sg" || normalized.startsWith("zh-sg-")
      || normalized === "zh-hans" || normalized.startsWith("zh-hans-")) return "zh-CN";
    if (normalized === "zh-tw" || normalized.startsWith("zh-tw-")
      || normalized === "zh-hk" || normalized.startsWith("zh-hk-")
      || normalized === "zh-mo" || normalized.startsWith("zh-mo-")
      || normalized === "zh-hant" || normalized.startsWith("zh-hant-")) return "zh-TW";
    if (normalized.startsWith("zh-")) return "zh-CN";
  }
  return "en";
}
