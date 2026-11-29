# UI-Audit (Branch `design/ui-refinement`)

Stand: Basis v0.20.0 plus Design-Layer `design/warm-elegant`. Gemessen mit Playwright gegen Beispiel-Sessions (`scripts/design-preview/fixtures.mjs`, ohne Modell) bei 320, 375, 768, 1024 und 1440 px. Ab 768 px und darunter mit Touch-Emulation, darüber mit Maus.

## Bestand

**Setup:** Next.js 16 (App Router, Turbopack im Dev, Webpack im Build), React 19, TypeScript. Styling mit Tailwind v4 (nur als Utilities, keine Tokens in der Config), großen globalen Stylesheets (`app/globals.css` mit 3 046 Zeilen, `settings.css`, `sidebar.css`, `sidebar-menu.css`), zwei CSS-Modules und ca. 1 000 Inline-`style={{…}}` in den Komponenten. Der Fork legt `app/design/*.css` als letzte Ebene darüber.

**Vorhandene Tokens:** Farben (14 Themes, CSS Custom Properties), Zeilenhöhen (`--row-height*`, `--row-button*`), `--top-bar-height`, Schriften (`--font-ui`, `--font-mono`), Radien, Schatten und Motion im Design-Layer. Es gab **keine** Skalen für Abstände, Typografie und Control-Größen.

### Wiederkehrende Komponenten

| Komponente | Ort |
| --- | --- |
| `ConfigButton` (primary/secondary/danger/ghost, small/default) | `components/SettingsUi.tsx:785`, CSS `app/settings.css:1305` |
| Trust-Dialog-Buttons | `app/settings.css:2736` |
| Login-Button | `app/globals.css:602` |
| Menü-Formular- und Frage-Buttons | `app/sidebar-menu.css:751`, `:851` |
| Toast-Aktion | `app/sidebar-menu.css:637` |
| Topbar-Buttons (inline) | `components/AppShell.tsx:2559` ff. |
| Sidebar-Footer (inline) | `components/AppShell.tsx:1756` |
| Senden | `components/ChatInput.tsx:3248` (`pw-send`) |
| Icon-Buttons | `.config-close-button` `settings.css:73`, `.file-viewer-icon-button` `globals.css:2527`, `.mermaid-zoom-icon-button` `globals.css:1862`, `.image-preview-close` `globals.css:1770`, `.sidebar-tool-button` `sidebar.css:1669`, `.markdown-code-action` `globals.css:1642` |
| Eingabefelder | `.config-add-source-input` `settings.css:1040`, `.mcp-add-input` `:2546`, `.oauth-paste-input` `:399`, `.model-context-input` `:559`, `.sidebar-search-input` `sidebar.css:1480`, `.sidebar-menu-filter-input` `sidebar-menu.css:209`, `.sidebar-worktree-input` `:727` |
| Schalter | `.config-switch` `settings.css:1401` |
| Cards | `.markdown-code-block` `globals.css:1571`, `.notice-shelf-item` (`ChatWindow.tsx:1515`), `.session-info-popover`, `.settings-theme-option` `settings.css:1818`, `.extension-widget-panel` `globals.css:931` |
| Navigation | Sidebar-Tabs `sidebar.css:1098`, Panel-Tabs `TabBar.tsx`, Settings-Tabs `settings.css:1592` |
| Datei-Chips | `components/TurnWrittenFiles.tsx:25` |

### Gleiche Absicht, verschiedene Werte

| Absicht | Gefundene Werte |
| --- | --- |
| Button-Höhe | 24, 26, 28, 30, 32, 34 px |
| Button-Radius | 5, 6, 7, 8, 9 px, 50 % |
| Input-Höhe / Radius / Padding | 24/28/29/32/36 px · 4/5/6/7 px · 7/8/9/10/11 px |
| Schriftgrößen | 9, 10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5, 14, 15, 16 px (Inline: 112× 11, 109× 12, 44× 10) |
| Radien gesamt | 1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 14, 18 px (CSS) und 2–14 px (Inline) |
| Inline-Padding | über 40 verschiedene Kombinationen, z. B. `6px 8px` / `6px 9px` / `6px 10px` / `7px 10px` / `8px 10px` |
| Danger | `#ef4444`, `rgba(239,68,68,…)`, Inline-`#d97706`, Token `--danger` |
| Transitions | 0.12 s, 0.14 s, 0.15 s, 120 ms, 180 ms, 0.45 s |
| Breakpoints | 380, 480, 640, 641, 959, 960 px, `pointer: coarse`, `hover` |

## Befunde nach Schweregrad

### Kritisch

1. **iOS-Zoom im Chat-Eingabefeld.** Der Design-Layer setzte das Eingabefeld fest auf 15 px (`composer.css`) und überschrieb damit Upstreams 16 px für Handys. **Behoben.**
2. **Zu kleine Touch-Ziele durch den Design-Layer.** Topbar, Sidebar-Kopf, Footer und Senden waren auf allen Breiten fest 30–34 px hoch, statt Upstreams 44 px auf Touch. Am Handy waren es 9 Ziele unter 44 px, am Tablet 45–59. **Behoben:** 0 am Handy.
3. **Kontrast der Danger- und Success-Buttons.** `#ef4444` auf Weiß hatte 3.76:1, Weiß auf `#16a34a` 3.30:1, beides unter AA. **Behoben:** Tokens mit 5.4:1 und 5.1:1.

### Mittel

4. **iOS-Zoom auf Tablets.** Die 16-px-Regel galt nur bis 640 px, auf dem iPad hatten die Font-Felder 12 px. **Behoben.**
5. **Hover auf Touch.** Hover-Regeln ohne `(hover: hover)` blieben nach dem Tippen hängen. **Behoben** im Design-Layer.
6. **Keine Abstands- und Typoskala.** Werte außerhalb jeder Skala (siehe Tabelle). **Behoben** im Design-Layer, Upstream-Dateien siehe offene Punkte.
7. **Reduced Motion** wirkte nur auf 5 Selektoren. **Behoben:** gilt jetzt global.
8. **Uneinheitliche Buttons** (Größen, Radien, Zustände; `:active` fehlte, Disabled sah dreierlei aus). **Behoben** über `controls.css`.

### Kosmetisch

9. Welcome-Titel und -Logo ignorierten auf dem Handy Upstreams kleinere Größe. **Behoben** (fluid per `clamp()`).
10. Lange Beschreibungszeilen in den Einstellungen (ca. 100 Zeichen). **Behoben:** `--measure` 70ch.
11. Datei-Chips, Code-Aktionen und Schalter unter 24 px (WCAG 2.5.8). **Behoben** bzw. über bestehende Hit-Box.
12. Am Desktop sind die Werkzeugtasten der Dateiliste genau 24 × 24 px (WCAG-Minimum, erfüllt).

## Zweite Runde: Entscheidungen

| Punkt | Entscheidung | Umsetzung |
| --- | --- | --- |
| Upstream-Code (Inline-Styles, `globals.css`) | nicht im Fork umbauen | nur die Touch-Zeilen (siehe unten) |
| Ränder von Eingabefeldern | 3:1 nur für Felder | `--border-field` (80 % `--text-dim` im Hintergrund): mindestens 3.37:1 in allen 13 Themes, auf Seite, Panel und Card |
| Zeilenlänge im Chat | nur Fließtext 70ch | Absätze, Listen, Zitate, Überschriften einer Antwort enden bei `--measure`; Code, Tabellen, Diagramme behalten die Spaltenbreite (Einstellung des Nutzers) |
| 44 px wirken klobig | klein zeichnen, groß treffen | Nachrichten-Aktionen, Datei-Chips, Copy, Process-Toggle: sichtbar 32 px, 12 px Abstand, unsichtbare `::after`-Fläche 6 px ringsum = 44 px ohne Überlappung (`--control-inline-touch`, `--hit-gap`) |
| Tablet-Reste | alle angehen | Touch-Zeilen beider Größen 44 px, Zeilen-Buttons 40 px in 44-px-Hitbox (`globals.css`, `ROW_SIZES`, Test, `docs/agents/sessions.md`); Minimap-Schloss 44-px-Fläche; Marke 44 px |

Dabei aufgefallen und behoben:

- Der Design-Layer hatte `--row-button` auf Touch auf 44 px gesetzt. Zusammen mit dem 2-px-Hitbox-Rand ergab das 48 px in einer 44-px-Zeile.
- Bei 768 px schnitt die Topbar mit 44-px-Buttons die Statistik-Kapsel ab. Jetzt stoßen die Buttons auf Touch ohne Abstand aneinander, und unter 960 px zeigt die Kapsel nur die Kontextanzeige.
- Die Composer-Leiste lief bei 768 px mit offener Sidebar rechts über, auch schon in Upstream. Die rechte Gruppe bricht jetzt in eine zweite Zeile um.

**Nicht lösbar ohne Funktionsänderung:** Die sieben Werkzeugtasten der Dateiliste bräuchten 7 × 44 = 308 px, die Sidebar ist standardmäßig 260 px breit. Auf dem Tablet bleiben sie 32 × 44 px. Ihre Flächen stoßen lückenlos aneinander, damit ist WCAG 2.5.8 (AA, 24 px) erfüllt, 2.5.5 (AAA, 44 px) nicht.

## Ergebnis der Messung (hell)

| Breite | Ziele zu klein vorher → nachher | Inputs < 16 px | Horizontaler Überlauf |
| --- | --- | --- | --- |
| 320 | 9 → 0 | 1 → 0 | keiner |
| 375 | 9 → 0 | 1 → 0 | keiner |
| 768 (Touch) | 48 → 8* | 1–2 → 0 | keiner |
| 1024 / 1440 | 8 → 0 | 0 | keiner |

Gemessen nach der zweiten Runde. Unsichtbare Trefferflächen (`::after`/`::before`) werden mitgezählt, mit einer Toleranz von 0,5 px.
\* Die sieben Werkzeugtasten der Dateiliste und ihr Abschnittstitel (siehe oben).
