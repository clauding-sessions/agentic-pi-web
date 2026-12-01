import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { gfmAutolinkEmail } from "./build/gfm-autolink-email.ts";
import { themeInit } from "./build/theme-init.ts";

const src = fileURLToPath(new URL("./src", import.meta.url));
const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };

// The API server (`pi2web`) serves the built files from dist/. In development,
// Vite serves the app and forwards /api to a running `pi2web` (P2W_DEV_API).
const api = process.env.P2W_DEV_API ?? "http://127.0.0.1:31415";

export default defineConfig({
  plugins: [gfmAutolinkEmail(), themeInit(), react(), tailwindcss()],
  define: { "import.meta.env.VITE_P2W_VERSION": JSON.stringify(version) },
  resolve: { alias: { "@": src } },
  build: {
    // As Pi Web's browserslist: old iOS Safari (16.2) must parse every chunk,
    // so class static blocks are lowered. Lookbehinds cannot be; see AGENTS.md.
    target: ["chrome111", "edge111", "firefox111", "safari16.2", "ios16.2"],
    outDir: "dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 4096,
  },
  server: {
    host: "127.0.0.1",
    proxy: { "/api": { target: api, changeOrigin: false } },
  },
});
