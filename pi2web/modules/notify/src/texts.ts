// The words of a session's completion push, in the locale its browser
// subscribed with. The web app's i18n messages say the same
// (`i18n.sessionComplete`, `i18n.taskFinished`); a test keeps them equal.

export const PUSH_LOCALES = ["en", "de", "zh-CN", "zh-TW"] as const;
export type PushLocale = (typeof PUSH_LOCALES)[number];

export const PUSH_TEXTS: Record<PushLocale, { sessionComplete: string; taskFinished: string }> = {
  en: { sessionComplete: "Session complete", taskFinished: "Task finished." },
  de: { sessionComplete: "Session abgeschlossen", taskFinished: "Aufgabe erledigt." },
  "zh-CN": { sessionComplete: "任务完成", taskFinished: "任务已完成。" },
  "zh-TW": { sessionComplete: "工作階段已完成", taskFinished: "任務已完成。" },
};

/** A locale the browser reported, as one we have words for; English otherwise (as Pi Web). */
export function pushLocale(locale: string | undefined): PushLocale {
  return PUSH_LOCALES.find((known) => known.toLowerCase() === locale?.toLowerCase()) ?? "en";
}
