# agentic-pi-web: Fork von pi-web

Dieser Fork von [agegr/pi-web](https://github.com/agegr/pi-web) ändert **nur das Design**: warm, ruhig, klassisch, angelehnt an Filament und Claude Desktop. Alle Funktionen bleiben wie im Original.

- **Design:** liegt komplett in `app/design/` (siehe `app/design/README.md`).
- **Komponenten:** bekommen nur `pw-*`-Klassen als Hooks.
- **Design-Vorschau:** `scripts/design-preview/` plus der Workflow `.github/workflows/design-preview.yml`, veröffentlicht auf GitHub Pages.

## Änderungen vom Original übernehmen

```sh
git remote add upstream https://github.com/agegr/pi-web   # einmalig
git fetch upstream
git switch main
git merge upstream/main          # oder: git rebase upstream/main
npm ci && npm run build && npm test
git push origin main             # aktualisiert auch die Pages-Vorschau
```

Konflikte sind selten, weil der Fork nur wenige Zeilen in Upstream-Dateien ändert:

| Datei | Änderung |
| --- | --- |
| `app/layout.tsx` | Import von `./design/index.css`, Schriften Inter und Source Serif 4, `themeColor` |
| `components/AppShell.tsx`, `MessageView.tsx`, `ChatWindow.tsx`, `ChatInput.tsx`, `TurnWrittenFiles.tsx` | `className="pw-…"` bzw. `data-…` an bestehenden Elementen |
| `components/SettingsUi.tsx` | `ConfigButton` bekommt die Größe `large`; Varianten- und Größen-Typen werden exportiert |
| `app/globals.css`, `lib/session-tree.ts`, `components/SessionTree.test.mjs`, `docs/agents/sessions.md` | Touch-Zeilen der Sidebar: beide Größen 44 px, Zeilen-Buttons 40 px (vorher 44/36 px und 32 px) |
| `.github/workflows/demo-pages.yml` | Deploy nur im Original-Repo (der Fork veröffentlicht die Design-Vorschau) |
| `.gitignore` | `design-preview-out/` |

Fehlt nach einem Upstream-Update ein Hook, weil Upstream das Element umgebaut hat, sieht die Stelle wieder wie im Original aus. In dem Fall den `pw-…`-Hook am neuen Element ergänzen. Die Tabelle der Hooks steht in `app/design/README.md`.

## GitHub Pages einrichten (einmalig)

1. Im Fork unter **Settings → Actions** die Workflows aktivieren. Bei Forks sind sie anfangs deaktiviert.
2. Unter **Settings → Pages → Build and deployment → Source** die Option **GitHub Actions** wählen.
3. Den Workflow **Design preview** starten, entweder über **Actions → Design preview → Run workflow** oder mit einem Push auf `main`.

Die Seite zeigt die echte pi-web-Oberfläche mit Beispiel-Sessions, statisch und ohne LLM. Oben in der Mitte lässt sich zwischen Chat, Antwort, Neue Session und Einstellungen sowie zwischen Hell und Dunkel wechseln.
