// Puts the theme script from src/lib/theme.ts into index.html, so the saved
// palette applies before the first paint, as Pi Web's layout did.
import type { Plugin } from "vite";
import { THEME_INIT_SCRIPT } from "../lib/appearance/theme.ts";

const MARKER = "<!-- theme-init: the saved palette before first paint (build/theme-init.ts) -->";

export function themeInit(): Plugin {
  return {
    name: "pi2web:theme-init",
    transformIndexHtml(html) {
      if (!html.includes(MARKER)) throw new Error("index.html lost the theme-init marker");
      return html.replace(MARKER, `<script>${THEME_INIT_SCRIPT}</script>`);
    },
  };
}
