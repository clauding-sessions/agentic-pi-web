/** The interface languages that ship with Pi2Web. */
export type Locale = "en" | "zh-CN" | "zh-TW" | "de"; // [agentic-fork] "de"

/** Values for a message's `{name}` placeholders. */
export type TranslationParams = Record<string, string | number>;

/** A language pack. */
export interface LocalePlugin {
  /** Unique id (a locale). */
  id: string;
  /** Its name in the language menu. */
  label: string;
  /** Messages by stable key. */
  messages: Record<string, string>;
}

/** A `t()` function: a message key and its interpolation params to the text in the current locale. */
export type Translate = (key: string, params?: TranslationParams) => string;
