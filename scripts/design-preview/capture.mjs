#!/usr/bin/env node
// Builds the static design preview for GitHub Pages: starts the built Pi Web
// (`npm run build` first) against seeded fixtures, renders a few views in a
// headless browser and saves each as a self-contained static page. No model
// is called and no script ships: the pages show the real UI's markup and CSS.
//
//   npm run build && node scripts/design-preview/capture.mjs [outDir]
//
// Env: PREVIEW_PORT (default 30199), PLAYWRIGHT_CHROMIUM_PATH (optional).
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { seedAgentDir } from "./fixtures.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = resolve(process.argv[2] ?? join(root, "design-preview-out"));
const port = Number(process.env.PREVIEW_PORT ?? 30199);
const base = `http://127.0.0.1:${port}`;

const work = mkdtempSync(join(tmpdir(), "pi-web-design-preview-"));
const home = join(work, "home");
const agentDir = join(work, "agent");
// The explorer shows a project folder; a tidy "~/pi-web" reads better than the
// checkout's path, so the project is a link to the repository under a fake home.
const projectDir = join(home, "pi-web");
mkdirSync(home, { recursive: true });
const { symlinkSync } = await import("node:fs");
symlinkSync(root, projectDir, "dir");
const { sessionId } = seedAgentDir(agentDir, projectDir);

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const server = spawn(process.execPath, [join(root, "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)], {
  cwd: root,
  env: { ...process.env, HOME: home, PI_CODING_AGENT_DIR: agentDir, PI_WEB_PASSWORD: "", NEXT_TELEMETRY_DISABLED: "1" },
  stdio: ["ignore", "inherit", "inherit"],
});

async function waitForServer() {
  for (let i = 0; i < 120; i++) {
    try {
      const response = await fetch(base, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("Pi Web did not start");
}

const VIEWS = [
  { file: "index", title: "Chat", path: `/?session=${sessionId}`, expand: true, top: true },
  { file: "reply", title: "Reply", path: `/?session=${sessionId}` },
  { file: "new", title: "New session", path: "/" },
  { file: "settings", title: "Settings", path: `/?session=${sessionId}`, click: ".pw-sidebar-footer button:last-child" },
];
const THEMES = [
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

const pageName = (view, theme) => (view.file === "index" && theme.id === "light" ? "index" : `${view.file}-${theme.id}`);

function switcher(view, theme) {
  const link = (v, t, label, active) => `<a href="./${pageName(v, t)}.html"${active ? ' aria-current="page"' : ""}>${label}</a>`;
  const views = VIEWS.map((v) => link(v, theme, v.title, v === view)).join("");
  const themes = THEMES.map((t) => link(view, t, t.label, t === theme)).join("");
  return `
<nav class="pw-preview-nav" aria-label="Design preview">
  <span class="pw-preview-badge">Design preview</span>${views}<span class="pw-preview-sep"></span>${themes}
</nav>
<style>
.pw-preview-nav{position:fixed;z-index:10000;left:50%;top:4px;transform:translateX(-50%);display:flex;align-items:center;gap:2px;padding:3px;border:1px solid var(--border);border-radius:999px;background:var(--bg-card);box-shadow:var(--shadow-pop);font:500 12px/1 var(--font-ui);white-space:nowrap}
.pw-preview-nav a{padding:6px 11px;border-radius:999px;color:var(--text-muted);text-decoration:none}
.pw-preview-nav a:hover{background:var(--bg-hover);color:var(--text)}
.pw-preview-nav a[aria-current]{background:var(--text);color:var(--bg)}
.pw-preview-badge{padding:0 10px 0 8px;color:var(--text-dim);font-weight:600}
.pw-preview-sep{width:1px;height:16px;margin:0 4px;background:var(--border)}
@media (max-width:1100px){.pw-preview-badge{display:none}.pw-preview-nav{top:auto;bottom:12px}}
</style>`;
}

const saved = new Set();
function saveAsset(urlPath, body) {
  const clean = decodeURIComponent(urlPath.split("?")[0]).replace(/^\/+/, "");
  if (!clean || saved.has(clean)) return;
  const target = join(outDir, clean);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, body);
  saved.add(clean);
}

// Absolute same-origin URLs become relative: Pages serves the site under /<repo>/.
const relativize = (text, prefix) => text
  .replace(/(href|src)="\/(?!\/)/g, `$1="${prefix}`)
  .replace(/url\((['"]?)\/(?!\/)/g, `url($1${prefix}`);

try {
  await waitForServer();
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {});
  for (const theme of THEMES) {
    for (const view of VIEWS) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme.id });
      await context.addInitScript((t) => {
        try { localStorage.setItem("pi-theme", t); localStorage.setItem("pi-locale", "en"); } catch { /* storage blocked */ }
      }, theme.id);
      const page = await context.newPage();
      page.on("response", async (response) => {
        const url = new URL(response.url());
        if (url.origin !== base || !response.ok()) return;
        if (!/\.(css|woff2?|ttf|otf|svg|png|jpe?g|webp|ico|gif)$/i.test(url.pathname)) return;
        try {
          const body = await response.body();
          // CSS keeps its own relative url()s; only root-relative ones change, to the site root.
          if (url.pathname.endsWith(".css")) {
            const depth = url.pathname.split("/").length - 2;
            saveAsset(url.pathname, relativize(body.toString("utf8"), "../".repeat(depth)));
          } else {
            saveAsset(url.pathname, body);
          }
        } catch { /* a redirect or a body Playwright no longer holds */ }
      });
      await page.goto(base + view.path, { waitUntil: "networkidle", timeout: 120_000 });
      await page.waitForTimeout(2000);
      if (view.expand) {
        for (const toggle of await page.locator(".pw-process-toggle[aria-expanded=false]").all()) await toggle.click();
      }
      if (view.click) await page.locator(view.click).first().click();
      if (view.top) {
        await page.evaluate(() => {
          const scroller = document.querySelector(".transcript-rows")?.closest(".overflow-x-hidden");
          if (scroller) scroller.scrollTop = 0;
        });
      }
      await page.mouse.move(130, 330);
      await page.waitForTimeout(800);
      // Remove what only works with a live server: scripts, notices, the scroll
      // position, which a static page restores through the inline transcript state.
      await page.evaluate(() => {
        document.querySelectorAll("script, link[rel=preload][as=script], link[rel=modulepreload], link[rel=manifest], nextjs-portal, .notice-shelf-item").forEach((el) => el.remove());
        const scroller = document.querySelector(".transcript-rows")?.closest(".overflow-x-hidden");
        if (scroller) scroller.setAttribute("data-preview-scroll", String(scroller.scrollTop));
      });
      let html = await page.content();
      html = relativize(html, "./");
      html = html.replace("</head>", `<title>Pi Web · ${view.title} · design preview</title>\n</head>`);
      html = html.replace(/<\/body>/, `${switcher(view, theme)}
<script>
// A url() inside a custom property resolves against the stylesheet that uses it, not this page:
// make the inline ones (file icons) absolute, then restore the transcript's scroll position.
var pageBase=new URL("./",location.href).href;
document.querySelectorAll("[style*='url(']").forEach(function(el){var st=el.getAttribute("style");["url(./","url('./",'url("./'].forEach(function(p){st=st.split(p).join(p.slice(0,-2)+pageBase)});el.setAttribute("style",st)});
document.querySelectorAll("[data-preview-scroll]").forEach(function(el){el.scrollTop=+el.getAttribute("data-preview-scroll")});
</script>
</body>`);
      writeFileSync(join(outDir, `${pageName(view, theme)}.html`), html);
      await context.close();
      console.log(`[design-preview] ${pageName(view, theme)}.html`);
    }
  }
  await browser.close();
  for (const icon of ["icons/icon-192.png", "favicon.ico"]) {
    const source = join(root, "public", icon);
    if (existsSync(source) && !saved.has(icon)) { mkdirSync(dirname(join(outDir, icon)), { recursive: true }); copyFileSync(source, join(outDir, icon)); }
  }
  writeFileSync(join(outDir, ".nojekyll"), "");
} finally {
  server.kill("SIGTERM");
  await Promise.race([once(server, "exit"), new Promise((r) => setTimeout(r, 5000))]);
  rmSync(work, { recursive: true, force: true });
}
