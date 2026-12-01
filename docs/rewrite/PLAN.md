# Plan: Neuaufbau auf dem System-pi, mit der bestehenden UI

Stand 2026-11-30. Arbeitsdokument. Die Projektdoku des neuen Projekts wird englisch.

Zugehörige Dokumente:
- REVIEW.md (nicht im Repo, beim Nutzer): Befunde, die der Neuaufbau beheben muss (S1–S13, W1–W4, B1–B10).
- [TASKS.md](TASKS.md): die Schritte, nacheinander abzuarbeiten.

## 1. Ziel

**Name:** **Pi2Web (P2W)**. npm-Paket und Befehl `pi2web`, Umgebungsvariablen mit Präfix `P2W_`.

**Ort:** Das neue Projekt entsteht in diesem Repo im Unterordner **`pi2web/`**. Der alte Code in der Wurzel bleibt bis zur Umstellung (T11.4) unverändert daneben und dient als Quelle zum Kopieren und als Referenz. `pi2web/` hat eigene `package.json`, eigenes Lockfile, eigene Checks und einen eigenen CI-Workflow. Die Wurzel-Werkzeuge ignorieren `pi2web/`.

**Übernehmen:**
- Die fertige UI aus diesem Repo: Pi-Web-Oberfläche, Design-Layer und Workflow-Editor.
- Das Workflow-System aus Branch `ccr-bc3c3c42-ecjjxh`, plus den Design-Fix `d7ed4dc` aus `ccr-c0092c00-tk27m9`.

**Ersetzen:** den Server darunter.

| Heute | Neu |
| --- | --- |
| Next.js (App Router, API-Routen, `proxy.ts`) | **Hono** auf **Node.js 22** (`@hono/node-server`), **Zod** an jeder Grenze |
| Next-Seiten | **Vite + React** SPA, dieselben Komponenten |
| pi-SDK 1.7.0 im Webserver-Prozess | **System-`pi`** als Kindprozess `pi --mode rpc` pro Session |
| Zugriffe auf pi-Interna (`lib/pi-sdk-internals.ts`) | pi's CLI-Befehle (`pi auth`, `pi install`, `pi mcp`, `pi --export`) und dokumentierte Dateien |
| Pi-Web-Extras im Serverprozess (Subagents, Side-Chats) | **Bridge**: eine mitgelieferte pi-Extension, nur öffentliche Extension-API |

Plattformen: Linux und macOS.

**Positionierung:** die sichere, nachprüfbare Kommandozentrale für pi, mit Workflows. Neue Unterscheidungsmerkmale gegenüber den anderen Web-UIs für pi:

1. Prozess-Isolation pro Session.
2. Optionale OS-Sandbox pro Session (bubblewrap unter Linux, `sandbox-exec` unter macOS).
3. Freigabe-Regeln für Werkzeugaufrufe: erlauben, nachfragen oder verbieten.
4. Sicher ab Werk (Token-Login, fail closed).
5. Ein Zeilenbudget pro Modul, das die CI prüft.

## 2. Leitprinzip: Der API-Vertrag bleibt

Die UI ruft heute etwa 116 `/api/*`-Routen auf, davon 46 für Workflows. Pfade und JSON-Formen bleiben gleich, damit die Komponenten fast unverändert übernommen werden können. Für jede Route gilt:

- Sie wird in Hono nachgebaut, mit einem Zod-Schema für Eingabe und Antwort.
- Dahinter steht statt des In-Prozess-SDK der RPC-Client, die pi-CLI oder ein Dateizugriff.
- Was sich ändern muss (z. B. Sicherheitsfixes), wird in `pi2web/docs/api-contract.md` notiert.

Auch das Event-Format bleibt: Das SSE-Stream-Format (`/api/agent/[id]/events`) sind pi's Session-Events, und `pi --mode rpc` liefert dieselben Events (`docs/json.md` im pi-Paket). `hooks/useAgentSession.ts` sollte daher weitgehend unverändert laufen. Das prüft Task T3.1 als Erstes.

Gering ist der Anpassungsbedarf in der UI:
- Nur 9 Client-Dateien importieren `next/*` (`link`, `navigation`, `dynamic`, `image`, `font`).
- Vier Dateien importieren aus pi: drei nur Typen, dazu `parseStreamingJson`.

## 3. Architektur

```
pi2web/
  packages/
    pi-rpc/       JSONL-Client für `pi --mode rpc` (keine Abhängigkeiten außer zod)
    server/       Hono-App: Auth, Sicherheit, SSE, Prozessverwaltung, Modul-Registry
    web/          Vite-SPA: übernommene Komponenten, Hooks, CSS, Design, i18n
    bridge/       pi-Extension: Tree-Navigation, Subagents, Side-Chats, Tool-Freigabe, Workflow-Tools
  modules/        Server-Seite je Bereich, jedes mit routes.ts, service.ts, schemas.ts, Tests
    chat/  sessions/  files/  git/  terminal/  settings/  notify/  workflows/
```

**Laufzeitbild:**

```
Browser ──HTTPS/HTTP──> Hono (127.0.0.1:30141, Token/Passwort)
                          ├─ pro Session: pi --mode rpc --session <datei> [--extension bridge] [Sandbox]
                          ├─ Kontrollprozess: pi --mode rpc --no-session (Modell-Liste, Befehle)
                          ├─ Bridge-Kanal: Unix-Socket + Geheimnis pro Prozess (Extension ↔ Server)
                          └─ node-pty Terminals
Internet ──> Öffentlicher Listener (eigener Port, nur wenn Workflows mit Webhook/Form/Chat aktiv)
```

**Technische Festlegungen (T0.2):**
- Node führt die TypeScript-Quellen direkt aus (Type Stripping, Node ≥ 22.19). Deshalb nur „erasable“ Syntax (`erasableSyntaxOnly`), relative Importe mit `.ts`-Endung, kein Build-Schritt in der Entwicklung. Für das npm-Paket baut T11.2 nach `dist/` (Node strippt keine Typen in `node_modules`).
- Tests: `node:test`, als `*.test.ts` neben dem Code.
- Werkzeuge: TypeScript 6.0 (typescript-eslint unterstützt 7.x noch nicht), ESLint 10 mit typescript-eslint `strict`.

**Regeln für jeden Code:**
- **Alles liegt in `pi2web/`** (Vorgabe des Nutzers, 2026-12-01). Aus dem alten Code wird nur kopiert; nichts außerhalb von `pi2web/` wird zur Laufzeit, beim Bauen oder in Tests verwendet. Geprüft, indem `pi2web/` allein an einen anderen Ort kopiert, installiert, gebaut und getestet wird. Außerhalb liegen nur der CI-Workflow (GitHub liest ihn nur aus der Repo-Wurzel) und diese Planungsdokumente.
- **Eine TypeScript-Version für alle Pakete, die neueste** (derzeit 6.0.3). Übernommene Tests werden angepasst, nicht der Compiler.
- **So wenige Abhängigkeiten wie möglich.** Jede steht mit Begründung in `pi2web/docs/dependencies.md`; was wenige Zeilen eigener Code leisten, bekommt kein Paket.
- Dateien höchstens ~400 Zeilen. Übernommene längere UI-Dateien stehen in `tools/loc-baseline.json` und dürfen nur schrumpfen (bestätigt 2026-12-01).
- Module importieren einander nicht, nur `packages/*`.
- Jede Route mit Zod-Schema.
- Kein `String(error)` an den Client.
- Kurze Kommentare (das Warum).

## 4. Sicherheit (Pflicht in jeder Phase)

| Befund | Umsetzung im Neuaufbau |
| --- | --- |
| S1, S2 | Zufallstoken als Standard, Passwort optional, kein Netzwerk-Bind ohne Auth, Docker fail closed |
| S3 | Export und fremde HTML-Dokumente immer mit `Content-Security-Policy: sandbox` |
| S4 | Seiten-CSP für die SPA; Remote-Bilder nur auf Klick |
| S5 | Git immer gehärtet (`core.fsmonitor=false`, `hooksPath=/dev/null`, `--no-ext-diff --no-textconv`) |
| S6 | pi und Extensions nur in Kindprozessen; das Server-Geheimnis ist ein eigener Zufallsschlüssel, nicht das Passwort |
| S7 | Datei-Freigaben ehrlich dokumentiert, Code vereinfacht |
| S8 | Exakte Versionen, Lockfile, Actions per SHA, Dependabot, `skills@<version>` mit `--` |
| S9–S13 | Server-Schlüssel mit Rotation, kurze Fehlertexte, Push-Endpunkte begrenzt, bereinigte Umgebung für Kindprozesse |
| W1, W2 | Öffentlicher Listener getrennt; Agent-Nodes hinter öffentlichen Triggern standardmäßig Read-only/Chat-only |
| W3, W4 | Code-Node und fremde Workflow-Plugins in eigenen Prozessen oder klar als vertrauenswürdig markiert |

## 5. Bekannte Lücken und Risiken (in Phase 1 prüfen)

| Thema | Risiko | Weg |
| --- | --- | --- |
| Speicher pro Session-Prozess | Viele offene Sessions | Messen (T1.6), Idle-Abschaltung, Limit |
| `navigate_tree` fehlt im RPC | „Edit from here“ | Bridge-Befehl über `ctx.navigateTree()`, per Prototyp bestätigt (T1.6) |
| `ctx.ui.custom()` in RPC nicht unterstützt | Pi Web zeigt solche TUI-Komponenten heute als Text mit Tastatureingabe; mit RPC fehlen sie | Gemessen in T1.6: echte Lücke. Vorschlag an pi (Entwurf: `pi2web/docs/proposals/rpc-custom-ui.md`), bis dahin dokumentieren. Entschieden 2026-12-01: Architektur bleibt |
| Speicher pro Session | ~100 MB je offener Session (T1.6) | Idle-Abschaltung 10 min, Limit 20, LRU-Verdrängung |
| OAuth-Login über `pi auth` | Gerätecode/URL aus der CLI lesen | Machbarkeit in T6.2 zuerst prüfen |
| MCP-Sign-in, -Test, Code-Mode-Status | Heute über SDK-Interna | `pi mcp …`-Befehle; Lücken als Feature-Requests an pi |
| Workflow-Agent und Builder nutzen In-Prozess-Extensions | Rückkanal zum Server | Bridge-Kanal (T7.1) |
| Session-Liste ohne SDK | Format-Drift | Eigener Leser nach `docs/session-format.md`, Test gegen echte pi-Dateien |
| Cookies gelten für alle Ports eines Hosts | Ein vom Agenten gestarteter Dev-Server auf `localhost:3000` bekommt das Session-Cookie, wenn der Browser ihn aufruft | Ohne Sandbox ohnehin gleiche Rechte; mit Sandbox (T8.1) Netzwerk-Isolation, sonst wäre das ein Ausbruch |

## 6. Funktionsabdeckung (nichts geht verloren)

| Funktion heute | Task |
| --- | --- |
| Chat, Streaming, Steer/Follow-up, Abort, Queue-Modi, `!`-Bash, Bilder, `@`/`#` | T3.1, T3.4 |
| Slash-Befehle inkl. `/compact` (immer sichtbar), Extension-Befehle mit Argumenten | T3.2 |
| Extension-Dialoge, Widgets, Statuszeile | T3.3 |
| Modell/Reasoning, Kontext und Kosten | T3.5 |
| Transkript-Rendering (Markdown, Mermaid, KaTeX, SVG, Tool-Karten, Code-Mode-Ansicht) | T2.1 (übernommen) |
| Session-Liste, Suche, Pins, Archiv, Projekte, Umbenennen, Löschen, Auto-Name | T4.1, T4.2 |
| Fork, Clone, Baum, Branch-Navigator, Edit-from-here | T4.3, T7.2 |
| Export | T4.4 |
| Dateibaum, Vorschauen, Upload (auch Ordner), Neu/Umbenennen/Verschieben/Löschen, Live-Refresh | T5.1 |
| Git-Status/-Diff, Worktrees | T5.2 |
| Terminal | T5.3 |
| Projektwahl, Projekt-Trust, Im Dateimanager öffnen | T5.4 |
| Modelle, models.json-Editor, Kataloge, Modell-Test | T6.1 |
| API-Keys, OAuth-Login, Provider-Nutzung | T6.2 |
| Skills, Plugins, Updates | T6.3, T6.4 |
| MCP (Formulare, Import, Test, Sign-in, Exposure, Code mode) | T6.5 |
| Proxy, Queue-Modi, Hinweise, Tool-Presets, Chat only, PowerShell entfällt (nur Linux/macOS) | T6.6, T7.4 |
| Subagents, Agents-Streifen, Side-Chats | T7.3 |
| Push, PWA, Ton, Debug-Panel | T10.1 |
| Themes, Design-Layer, Schriften, i18n | T2.1, T10.2 |
| Workflows P0–P7 (Editor, Engine, Trigger, Code, Plugins, Hosted Forms/Chat, Insights, Evaluations, Vorlagen, Build with pi) | T9.1–T9.6 |
| **Neu:** Werkzeug-Freigabe, Session-Sandbox, Token-Login | T7.4, T8.1, T1.3 |
