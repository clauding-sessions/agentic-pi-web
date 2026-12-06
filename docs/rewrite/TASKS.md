# Aufgabenliste Neuaufbau

Nacheinander abarbeiten, eine Task pro Arbeitsschritt bzw. Session. Grundlage: [PLAN.md](PLAN.md), Befunde: REVIEW.md (nicht im Repo, beim Nutzer).

## So wird eine Task ausgeführt

Neue Session starten und schreiben:

> Führe Task **T<x.y>** aus `docs/rewrite/TASKS.md` aus. Lies vorher PLAN.md und die in der Task genannten Quellen.

**Begriffe:**
- **Quelle:** der bestehende Code im Wurzelverzeichnis dieses Repos (`app/`, `components/`, `hooks/`, `lib/`, …) auf dem Stand des Workflow-Branches `ccr-bc3c3c42-ecjjxh` plus Commit `d7ed4dc` (wird in T0.1 auf `main` zusammengeführt).
- **Ziel:** der Unterordner **`pi2web/`** in diesem Repo, das neue Projekt **Pi2Web (P2W)**.
- Alt und neu liegen nebeneinander, bis T11.4 umstellt. Die Quelle wird bis dahin nicht verändert, nur gelesen und nach `pi2web/` kopiert.

**Branches (geändert 2026-12-04, Vorgabe des Nutzers):** Jede Session arbeitet auf ihrem eigenen Branch und **startet vom aktuellen `main`**. **Kein Pull Request.** Am Ende einer Task wird ihr Commit auf den Session-Branch gepusht und `main` per Fast-Forward auf diesen Stand gesetzt (`git push origin HEAD:main`). Die nächste Session findet die Arbeit so auf `main`.

**Vor jeder Task prüfen, wo wir stehen:** `git fetch origin` und die Remote-Branches nach Commits `T<x.y>: …` durchsehen, die noch nicht auf `main` sind (`git log origin/main..origin/<branch>`). Liegt die Task schon auf einem Branch, wird dieser Stand nach `main` übernommen, statt die Task neu zu machen.

**Für jede Task gilt (Definition of Done):**
1. In `pi2web/` sind Tests, Typecheck (`tsc --noEmit`) und Lint grün. Neue Logik hat Tests; übernommene Tests laufen mit. Die Checks der Wurzel bleiben ebenfalls grün.
2. Jede neue Route hat ein Zod-Schema, kurze Fehlertexte und kein `String(error)`.
3. Sicherheits-Checkliste der Task abgehakt (falls vorhanden).
4. Ein Commit pro Task, Nachricht `T<x.y>: …`, gepusht, `main` per Fast-Forward nachgezogen (kein Pull Request).
5. In dieser Datei: Kästchen abhaken und eine Zeile „Ergebnis/Notizen“ ergänzen.
6. **Abweichungen** (vom Plan, von der Task oder vom Verhalten von Pi Web) mit Kennung `T<x.y>/<n>` und Status in [ABWEICHUNGEN.md](ABWEICHUNGEN.md) eintragen, im Commit der Task; bei der Task hier nur darauf verweisen. Entscheidungen mit Sicherheitsbezug zusätzlich in PLAN §8. Alle offenen Abweichungen gehen Nutzer und Agent ganz zum Schluss gemeinsam durch (vor T11.4).

**Kontrollpunkte** (⛳) heißen: anhalten und dem Nutzer berichten, bevor es weitergeht.

---

## Phase 0: Vorbereitung

- [x] **T0.1 ⛳ Quellstand auf `main` zusammenführen**
  - **Ziel:** `main` enthält den vollständigen Stand, der übernommen wird.
  - **Schritte:**
    - Ein Pull Request führt `ccr-bc3c3c42-ecjjxh` (Workflows, Design) und Commit `d7ed4dc` (Design-Fix) nach `main`. Konflikte auflösen, die Checks der Wurzel laufen lassen.
    - Dokumentations-Branches (Screenshots, `ccr-c0092c00-tk27m9`) nur übernehmen, wenn der Nutzer das will.
  - ⛳ Der Nutzer prüft und merged den PR.
  - **Abnahme:** `main` enthält `lib/workflows/`, und die Checks der Wurzel sind wie vorher (bis auf die 4 bekannten umgebungsbedingten Testfehler).
  - **Ergebnis:** Auf dem Arbeitsbranch `ccr-8ccb2133-fywrdc` zusammengeführt (Merge von `ccr-bc3c3c42-ecjjxh`, Cherry-Pick von `d7ed4dc` ohne die Screenshots). Kommt mit dem PR dieses Branches nach `main`. Typecheck und Lint grün; Tests 3857/3864 grün, 4 Fehler wie bekannt umgebungsbedingt (root, Worktree-Test, Modell-Scope durch Umgebungs-Credentials, Chat-only-Integration).

- [x] **T0.2 Unterordner `pi2web/` anlegen**
  - **Ziel:** ein eigenständiges Projekt in `pi2web/`, das die Wurzel nicht stört.
  - **Schritte in `pi2web/`:**
    - Eigene `package.json` mit npm-Workspaces (`packages/*`, `modules/*`) und eigenem Lockfile, Node 22.19+, TypeScript strict, ESLint, `node:test`.
    - `.editorconfig`, `.gitignore`.
    - `README.md`, `SECURITY.md`, `CONTRIBUTING.md`, alles englisch.
    - `LICENSE` als Verweis auf die Wurzel-Lizenz; dort die Zeile „Copyright (c) 2026 agegr“ behalten und eine eigene ergänzen.
  - **Schritte in der Wurzel:**
    - `pi2web/` von den Wurzel-Werkzeugen ausnehmen: `tsconfig.json` (`exclude`), `eslint.config.mjs` (`ignores`), `.dockerignore`.
    - Das npm-Paket der Wurzel (`files`) enthält `pi2web/` nicht.
  - **CI:** ein eigener Workflow `pi2web.yml` mit `working-directory: pi2web`, per SHA gepinnten Actions und Dependabot für `pi2web/`.
  - **Abnahme:** Die CI für `pi2web/` läuft grün auf dem leeren Gerüst; die Wurzel-Checks sind unverändert grün.
  - **Ergebnis:** `npm run check` (Typecheck, Lint, Zeilenbudget `tools/loc-budget.ts`, Tests) grün. CI `.github/workflows/pi2web.yml` auf Linux und macOS, Actions per SHA. Dependabot für `pi2web/` und Actions. Die Zeilenbudget-Prüfung aus T11.3 ist damit schon da.

- [x] **T0.3 Quellstand festhalten und API-Vertrag inventarisieren**
  - **Schritte:**
    - `pi2web/docs/PROVENANCE.md` anlegen: Commit-SHA von `main` nach T0.1, Lizenzhinweis zum Original (agegr/pi-web, MIT).
    - `pi2web/docs/api-contract.md` anlegen: alle `/api/*`-Aufrufe der UI (aus `components/`, `hooks/`, `lib/workflows/client/`), je mit Methode, Parametern, Antwortform, zuständigem Modul und künftigem Backend (RPC, CLI, Datei).
  - **Abnahme:** Jede Route aus `app/api/**` der Quelle steht in der Tabelle, auch ungenutzte (diese markiert).
  - **Ergebnis:** 127 Routen (116 `/api`, davon 46 Workflows, 10 öffentliche, Manifest) mit Methoden, Query-Parametern, Modul, Backend und Task. Body- und Antwortformen werden beim Portieren als Zod-Schema festgehalten, nicht vorab. Ungenutzt: `/api/workflows/:id/versions/:versionId/restore`. Erkenntnis: Die UI erwartet `message_update` schon heute ohne kumulierte Nachricht, genau wie das RPC-Protokoll.

## Phase 1: Fundament

- [x] **T1.1 `packages/pi-rpc`: RPC-Client**
  - **Schritte:**
    - pi starten, JSONL-Framing streng nach pi's `docs/rpc.md` (nur LF trennt Datensätze; kein `readline`).
    - Antworten per `id` zuordnen, Events verteilen.
    - Extension-UI-Requests und -Responses.
    - Backpressure auf stdin/stdout, Timeouts, Prozessende und Absturz.
    - Zod-Schemas für Responses und Events (unbekannte Felder durchlassen).
  - **Tests:** gegen ein Fake-pi-Skript; ein Integrationstest gegen echtes `pi`, falls installiert (sonst übersprungen).
  - **Abnahme:** `prompt`, `abort`, `get_state`, `get_commands`, `compact` und ein Extension-Dialog funktionieren im Test.
  - **Ergebnis:** `RpcClient` (~230 Zeilen), JSONL-Decoder mit Größenlimit und Resync, typisierte Helfer für die benötigten Befehle. 22 Tests: Fake-pi für Fehlerfälle (Absturz, Timeout, kaputte Ausgabe, fehlendes Binary, SIGTERM/SIGKILL), dazu 4 Tests gegen das **echte pi 1.7.0 mit einem Mock-LLM** (`@pi2web/pi-rpc/testing`: OpenAI-kompatibler Server und `--agent-dir`). Damit laufen auch alle späteren E2E-Tests ohne API-Key. Die CI installiert pi 1.7.0.

- [x] **T1.2 pi finden und prüfen**
  - **Schritte:**
    - `PI_BIN` oder `pi` im `PATH` auflösen und `pi --version` lesen.
    - Mindestversion festlegen und prüfen.
    - Verständliche Fehlermeldung, wenn pi fehlt oder zu alt ist (Server-Log und UI-Hinweis).
  - **Abnahme:** Tests für gefunden, fehlt und zu alt.
  - **Ergebnis:** `packages/server/src/pi-binary.ts`. `P2W_PI_BIN` (absoluter Pfad oder Befehlsname) oder `pi` im `PATH`; relative PATH-Einträge werden nie durchsucht. Mindestversion 1.7.0. Meldungen nennen Installationsweg bzw. `pi update`. Den UI-Hinweis liefert der Status-Endpunkt aus T1.3.

- [x] **T1.3 `packages/server`: Hono-Kern und Sicherheit**
  - **Quelle zum Portieren:** `lib/request-security.ts`, `lib/web-auth.ts`, `lib/auth-throttle.ts`, `lib/frame-ancestors.ts`, `proxy.ts` und ihre Tests.
  - **Schritte:**
    - Host-Allowlist, Origin- und Fetch-Metadata-Prüfung.
    - Auth: Zufallstoken als Standard (Datei 0600 im Agent-Verzeichnis, Start-URL mit Token), Passwort optional, Basic-Auth für API-Clients.
    - Server-Schlüssel getrennt vom Passwort, mit Rotation (S9).
    - Fail closed bei Nicht-Loopback ohne Auth (S2).
    - `secureHeaders` mit CSP für die SPA (S4), Body-Limits, Fehler-Handler ohne Interna (S11), SSE-Helfer, Auslieferung der SPA, Modul-Registry.
  - **Sicherheits-Checkliste:** S1, S2, S4, S9, S11. Die Umgehungsversuche aus dem Review nachstellen (kodierte Pfade, Host-Header, Cross-Site-POST).
  - **Abnahme:** Die Sicherheitstests sind grün, und ein Modul lässt sich mit einer Zeile registrieren.
  - **Ergebnis:**
    - Kette: Request-Guard → Auth → Body-Limit (1 MiB, pro Pfad erweiterbar) → Route; Sicherheits-Header außen, auch auf Ablehnungen.
    - Auth: Zugangstoken als Standard (`~/.pi/pi2web/access-token`, 0600, Start-URL `/?token=…`, danach aus der Adresse entfernt), Passwort optional (`P2W_PASSWORD`), `P2W_AUTH=none` nur auf Loopback. Fail closed: kein Netzwerk-Bind ohne Auth oder mit Passwort unter 12 Zeichen.
    - Cookie mit eigenem Server-Schlüssel signiert und an das aktuelle Credential gebunden; `pi2web rotate-secrets` meldet alle ab (S9).
    - Neu gegenüber Pi Web: `Sec-Fetch-Site: same-site` wird abgelehnt. Der alte Code ließ solche Anfragen ohne Origin durch, z. B. GETs mit Cookie von einem Dev-Server auf `localhost:3000`.
    - SSE-Helfer mit Heartbeat und Abbruch langsamer Clients (sonst unbegrenzter Puffer).
    - Status-Endpunkt `/api/status` meldet den pi-Check (UI-Hinweis aus T1.2).
    - Live nachgestellt: falscher/doppelter/fehlender Host, absolute-form, `//api`, `..`/`%2e%2e`, `x-middleware-subrequest`, Cross-Site-Login: alle abgewiesen.

- [x] **T1.4 Session-Prozessverwaltung**
  - **Schritte:**
    - Pro Session einen Prozess `pi --mode rpc --session <datei>` starten, wiederverwenden und beenden.
    - Idle-Timeout (`P2W_IDLE_TIMEOUT_MS`), Limit gleichzeitiger Prozesse, Lease.
    - Absturz und Neustart, sauberes Herunterfahren mit dem Server.
    - Bereinigte Umgebung (ohne Server-Geheimnisse, S13).
    - Ein Kontrollprozess (`--no-session`) für globale Abfragen.
  - **Abnahme:** Integrationstest mit Fake-pi; Debug-Status listet die Prozesse.
  - **Ergebnis:** `packages/server/src/processes.ts`.
    - Neue Sessions starten mit `--session-id <uuid>`, so steht die ID sofort fest. Bestehende Sessions öffnen über `--session <datei>`.
    - Prozessgruppe pro pi: Beim Beenden gehen auch die Befehle mit, die die Tools gestartet haben.
    - Idle-Abschaltung (`P2W_IDLE_TIMEOUT_MS`, Standard 10 min), nicht bei laufendem Run, laufender Kompaktierung oder offenem Dialog; vorher fragt sie pi per `get_state`. Lease verlängert.
    - Limit (`P2W_MAX_PROCESSES`, Standard 20): Am Limit macht die am längsten ungenutzte Leerlauf-Session Platz; sind alle beschäftigt, gibt es eine klare 503.
    - Absturz: wird gemeldet, Neustart bei der nächsten Nutzung, ab 3 Abstürzen pro Minute gesperrt. Ein fehlgeschlagener Start zählt nicht als Absturz und gibt keine stderr-Details an den Client.
    - Umgebung ohne `P2W_*`/`PI_WEB_*`; Kontrollprozess `--no-session` außerhalb des Limits.
    - Herunterfahren: erst pi-Prozesse geordnet, dann der HTTP-Server.
    - Getestet mit Fake-pi (11 Tests) und echtem pi (neue Session gespeichert, wieder geöffnet).

- [x] **T1.5 Minimaler Chat-Durchstich (Wegwerf-Seite)**
  - **Ziel:** eine einfache HTML-Seite im Server, nicht die echte UI.
  - **Umfang:** Session öffnen, Prompt senden, Streaming sehen, `/compact`, ein Extension-Dialog.
  - **Abnahme:** Funktioniert gegen echtes System-pi.
  - **Ergebnis:**
    - Statt Wegwerf-Routen gleich das Modul `modules/chat` mit den echten Routen aus dem API-Vertrag: `/api/agent/new`, `/api/agent/:id` (GET/POST), `/events` (SSE), `/lease`. Nur die Seite `/dev/chat` (mit `P2W_DEV=1`) ist Wegwerf-Code.
    - Befehle laufen über eine Allowlist; Befehle, die die Session des Prozesses wechseln (`new_session`, `switch_session`, `fork`, `clone`) oder Dateien schreiben (`export_html`), sind gesperrt, bis T4.3/T4.4 sie über eigene Routen anbieten.
    - Ablehnungen von pi gehen mit `code: prompt_rejected` an die UI, interne Fehler nicht.
    - Startpunkt (`main.ts`, Modulliste) nach `pi2web/src/` verschoben, damit Server und Module keinen Zyklus bilden.
    - Browser-E2E (Playwright) gegen das echte pi mit Mock-LLM: Antwort streamen, `/compact`, Extension-Dialog, keine Konsolenfehler unter der CSP.

- [x] **T1.6 ⛳ Messen und Go/No-Go**
  - **Messen:** Speicher und Startzeit pro Session-Prozess (1, 5, 20 Sessions), Zeit bis zum ersten Token im Vergleich zu Pi Web.
  - **Prüfen:** die Lücken aus PLAN.md §5 (`navigate_tree`, `custom()`).
  - **Ergebnis:** `docs/measurements.md`.
  - ⛳ **Nutzer entscheidet**, ob es mit dieser Architektur weitergeht.
  - **Ergebnis:** `pi2web/docs/measurements.md`, Messwerkzeug `pi2web/tools/measure.ts`.
    - Pro offener Session etwa 100 MB RSS (20 Sessions: 2 GB; In-Prozess-SDK: etwa 160 MB insgesamt), Start 0,3 s, erstes Token 50 ms nach dem Prompt.
    - `navigate_tree`: per Bridge-Befehl gelöst (Prototyp mit echtem pi).
    - `ctx.ui.custom()`: **Lücke.** Pi Web zeigt TUI-Komponenten von Extensions als Text, im RPC-Modus gibt pi `undefined` zurück.
    - Empfehlung: Architektur beibehalten, für `custom()` einen Vorschlag bei pi einreichen.
    - **Entscheidung des Nutzers (2026-12-01): Go.** Ein pi-Prozess pro Session bleibt. Der Vorschlag an pi liegt als Entwurf in `pi2web/docs/proposals/rpc-custom-ui.md` und wird vom Nutzer eingereicht. Bis pi ihn umsetzt, ist die Lücke dokumentiert.

## Phase 2: UI übernehmen

- [x] **T2.1 `packages/web`: Vite-Gerüst und Übernahme**
  - **Kopieren** (aus der Wurzel nach `pi2web/packages/web/`, die Originale bleiben unverändert): `components/`, `hooks/`, die Client-Teile von `lib/` (Markdown, i18n, Typen, Helfer), `app/*.css`, `app/design/`, `components/workflows/`, `lib/workflows/client/`, `public/`.
  - **Ersetzen:**
    - `next/link`, `next/navigation`, `next/dynamic`, `next/image`, `next/font` (9 Dateien) durch Router, `React.lazy`, `<img>` und lokale Schriften.
    - pi-Typimporte durch lokale Typen; `parseStreamingJson` als kleine eigene Funktion.
  - **Bauen:** Die Safari-16.2-Regeln aus AGENTS.md (keine Lookbehinds, `browserslist`) und der GFM-Loader (`lib/gfm-autolink-email-loader.cjs`) werden in Vite umgesetzt.
  - **Abnahme:** `vite build` grün, die App lädt (API-Fehler sind hier noch erwartet).
  - **Ergebnis:** `pi2web/packages/web/` (Übersicht in dessen README).
    - Kopiert wurde der Import-Graph der Seiten `/`, `/login` und `/workflows/**`: 317 Dateien, Pfade gleich, damit die `@/`-Importe bleiben. Server-Dateien, die die UI nur für Typen importiert (11), liegen am selben Pfad als reine Typdateien.
    - `next/*` ersetzt: eigener kleiner Router auf der History API (`useRouter`, `useSearchParams`, `useParams`, `Link`), `lazyComponent` statt `next/dynamic`, `<img>`, Schriftdateien im Ordner statt `next/font`. Keine neue Router-Abhängigkeit.
    - pi-Typen lokal in `lib/pi-sdk-types.ts`, inkl. der genauen `message_update`-Events des RPC-Modus; `parseStreamingJson` als eigene Funktion ohne Abhängigkeit.
    - Versionen: Pi2Web aus `package.json` beim Build, pi zur Laufzeit aus `/api/status` (das System-pi kann sich ändern).
    - Safari 16.2: Build-Ziel `safari16.2`; `build/check-legacy-syntax.ts` lässt den Build bei Lookbehind-Literalen oder `static {}` scheitern. `mdast-util-gfm-autolink-literal` 2.1.x bringt neue Lookbehinds mit, daher per `overrides` auf 2.0.1 gepinnt wie in Pi Web; der GFM-Loader ist ein Vite-Plugin.
    - Zeilenbudget: Die 53 übernommenen Dateien über 400 Zeilen stehen in `tools/loc-baseline.json` und dürfen nur schrumpfen (`node tools/loc-budget.ts --update` senkt die Einträge). Neue Dateien: 400. **Abweichung vom Plan, Bestätigung durch den Nutzer offen.**
    - Geprüft: `vite build` grün, Typecheck grün, die Seiten `/`, `/workflows` und `/login` rendern im Browser über den Pi2Web-Server (`P2W_WEB_DIR`). Offen für T2.2: das Theme-Skript braucht einen CSP-Hash, ein Standard für `P2W_WEB_DIR`.
    - Nachtrag nach Rückmeldung des Nutzers: `partial-json` durch eigenen Code ersetzt (deckungsgleich mit pi über alle Präfixe typischer Argumente, als Test gegen das System-pi), die drei Fontsource-Pakete durch die fünf Schriftdateien im Ordner. Übersicht aller Abhängigkeiten: `pi2web/docs/dependencies.md`.
    - Nebenbei behoben (eigener Commit): Die Prozessverwaltung (T1.4) sah eine Session zwischen der Antwort `disposition: "started"` und `agent_start` als untätig und hätte sie verdrängen können.

- [x] **T2.2 Einstieg, Login, PWA**
  - **Umfang:**
    - `app/page.tsx`, `app/layout.tsx`, `app/login/page.tsx` und `app/workflows/` als SPA-Routen.
    - Token- und Passwort-Login.
    - Manifest (`PI_WEB_APP_NAME`) und Service Worker.
    - Theme-Init-Skript per CSP-Hash.
  - **Abnahme:** Login funktioniert, die Seite lädt unter der CSP ohne Konsolenfehler.
  - **Ergebnis:**
    - Routen `/`, `/login`, `/workflows/**` im SPA (aus T2.1). `pi2web` liefert `packages/web/dist` ohne weitere Einstellung aus, sobald gebaut (`P2W_WEB_DIR` überschreibt).
    - Login-Seite für beide Modi: fragt `GET /api/web-auth`, zeigt im Token-Modus „Zugangstoken“ samt Hinweis auf den Start-Link, leitet weiter, wenn schon angemeldet oder Auth aus ist. Neue Texte in allen vier Sprachen.
    - Theme-Skript: der Server hasht beim Ausliefern die Inline-Skripte der HTML-Seite und setzt sie in `script-src`. So passt die CSP zu jedem Build, ohne `unsafe-inline`.
    - Manifest als Server-Route, Name aus `P2W_APP_NAME` (Standard `Pi2Web`). Service Worker: Cache-Präfix `pi2web`, Vite-Assets (`/assets/`) statt `/_next/static/`.
    - Sichtbarer Produktname „Pi2Web“ in Titel, Marke, Login, Offline-Seite. Offen: Übersetzungstexte nennen noch „Pi Web“ und `PI_WEB_*`-Variablen (107 Stellen); anpassen, wenn die jeweilige Funktion portiert wird, spätestens T10.2. Erledigt in T10.2.
    - `Permissions-Policy` ohne `bluetooth` (Chromium meldete das unbekannte Feature bei jedem Seitenaufruf als Warnung).
    - Zeilenbudget: Übersetzungskataloge (`messages/`) sind Daten und zählen nicht.
    - Tests: Server (CSP-Hash, Manifest), Browser-E2E `src/web.e2e.test.ts` (Start-Link, Login-Seite mit falschem und richtigem Token, keine Konsolenfehler oder -warnungen außer erwarteten 404 noch fehlender API-Routen). Die CI baut die App jetzt vor den Tests.

- [x] **T2.3 Client-Tests übernehmen**
  - **Umfang:** Die `*.test.mjs` aus `components/`, `hooks/`, `lib/` (Client-Teil) und `lib/workflows/client/` laufen in `pi2web/`.
  - **Abnahme:** Alle laufen. Tests, die nur Next betreffen, sind gelöscht und mit Begründung notiert.
  - **Ergebnis:** 226 Testdateien mit 1932 Tests laufen grün (`npm run test:web`, Teil von `npm run check`). Übersicht: `pi2web/docs/tests-takeover.md`.
    - Das Web-Paket liegt jetzt im Layout von Pi Web (`app/`, `components/`, `hooks/`, `lib/`, `public/` direkt im Paket statt unter `src/`). So lösen die Tests `@/` (jiti mit `tsconfigPaths` bzw. `alias: {"@": cwd}`) unverändert auf, und spätere Übernahmen aus Pi Web bleiben einfach.
    - Eine TypeScript-Version für alles (6.0.3, Vorgabe des Nutzers): 6 Tests, die Quelltextausschnitte mit `ts.transpileModule` als Ausdruck auswerten, entfernen das `"use strict"`, das TypeScript 6 voranstellt.
    - Vergleichstests gegen pi (`jsonc`, `session-stats`, `terminal-input`, `terminal-control-keys`) laden das **System-pi** über `test-support/system-pi.mjs` und werden ohne pi übersprungen.
    - Angepasst: Marke `Pi2Web`, pi-Version erst zur Laufzeit, `/assets/` statt `/_next/static/`, kein `demo/`. Im Code dafür: Version als `__P2W_VERSION__`, `import.meta.env?.PROD`, damit die Module auch unter Node laufen.
    - Nicht übernommen: 253 Server-Tests. Jeder ist in `tests-takeover.md` der Task zugeordnet, die seinen Code portiert; 8 entfallen (Next-Konfiguration, SDK-Interna, schon neu gebaut: GFM-Loader, Request-Sicherheit, Manifest).

## Phase 3: Chat über RPC

- [x] **T3.1 Agent-Routen auf RPC**
  - **Routen:** `/api/agent/new`, `/api/agent/[id]` (GET/POST), `/api/agent/[id]/events`, `/api/agent/[id]/lease`, `/api/agent/running`, `/api/sessions/[id]/state`.
  - **Zuerst:** prüfen, ob die RPC-Events 1:1 zu `hooks/useAgentSession.ts` passen; Abweichungen in einer Adapter-Datei auf dem Server ausgleichen, nicht in der UI.
  - **Abnahme:** Mit der echten UI chatten, inkl. Streaming und Abbruch.
  - **Stand:** Schritt „Zuerst“ erledigt: `pi2web/docs/event-adapter.md`. pi's eigene Events passen 1:1; Pi Webs Server erzeugte aber zehn weitere (`connected`, Antwort-Snapshot, Daten-Heartbeat, `prompt_done`/`prompt_error`, `user_message_entry`, `bash_output`, `extension_ui_closed`, `session_ended`, `startup_error`) und formte einige um. Die Analyse legt fest, woraus der Adapter sie über RPC gewinnt, und welche UI-Befehle RPC nicht kennt (`get_argument_completions`, `reload`, `get_tools`/`set_tools`, `navigate_tree`, `extension_ui_input`) und in welcher Task sie gelöst werden. Umsetzung folgt.
  - **Ergebnis:** Adapter in `modules/chat` (`events.ts`, `reply.ts`, `session-adapter.ts`), alle sechs Routen auf RPC; Stand in `pi2web/docs/event-adapter.md` („As built“).
    - Ein Adapter pro pi-Prozess, angelegt über `ProcessManager.onStart`. Er hält die Antwort bis jetzt (Snapshot für spät verbundene Seiten), laufende Tool-Aufrufe und offene Dialoge, und erzeugt `prompt_done`, `user_message_entry`, `bash_output`, `extension_ui_closed`, `session_ended`.
    - Eine Session, deren pi nicht läuft, startet beim Öffnen des Streams oder beim nächsten Befehl aus ihrer Datei (Suche per ID, erstes Stück von T4.1).
    - Neu im Fundament: `RpcClient.request(…, { onAnswer })` (Antwort vor den Events desselben Datenblocks), Exit-Grund statt `crashed` (`session_ended` nur, wenn pi sich selbst sauber beendet), SSE begrenzt den Rückstau nach Bytes (Deltas fallen ab 512 KiB weg, Abbruch ab 16 MiB), die Control-Session ist über `/api/agent/control` nicht erreichbar.
    - Abnahme: `src/chat-ui.e2e.test.ts` chattet in der echten UI mit echtem Server und System-pi (Mock-Modell), inkl. Streaming und Stop. Die Projektprüfung (T5.4) und die Session-Liste (T4.1), die die Seite dafür braucht, beantwortet der Test im Browser; alle Agent-Routen sind echt.
    - Bewusst anders als Pi Web: `tool_execution_end` trägt immer das angezeigte Ergebnis (RPC zeigt den Ausführungsmodus nicht).
    - Alte Tests: neu geschrieben oder der Task ihres Codes zugeordnet (`tests-takeover.md`).

- [x] **T3.2 Slash-Befehle (behebt B9)**
  - **Umfang:**
    - Palette aus `get_commands` plus die eingebauten Befehle (`compact`, `auto-compact`, `reload`, `name`, `session`, `copy`, `clone`, `side`, `mcp`).
    - **`/compact` immer sichtbar**; während eines Laufs wird es eingereiht.
    - Argument-Vervollständigung für Extension-Befehle.
  - **Abnahme:** E2E-Test „/ zeigt compact“, im Leerlauf und während eines Laufs.
  - **Ergebnis:** Palette aus `get_commands` plus eingebauten Befehlen (war mit T2.1 schon da). `/compact` steht jetzt auch während eines Laufs in der Palette (B9); der Adapter hält es bis zum Ende des Laufs zurück, weil pi's `compact()` einen Lauf sonst abbricht. Stand in `pi2web/docs/event-adapter.md` („Ordering“).
    - Prompts, die pi während einer Komprimierung ablehnt, parkt der Adapter als Queue-Zeilen und schickt sie danach in Reihenfolge (wie pi's TUI und Pi Web). Stop und Recall geben pi's Queue und die geparkten Prompts samt Bildern zurück.
    - „Stop compaction“ nimmt ein wartendes `/compact` zurück, ohne den Lauf zu stoppen; eine laufende Komprimierung beendet pi's `abort`.
    - `/reload`: RPC hat kein `reload`; der Server startet pi auf derselben Session-Datei neu. Während eines Laufs abgelehnt, wie in pi.
    - Abnahme: `src/chat-ui.e2e.test.ts` „/ zeigt compact“ im Leerlauf und während eines Laufs; der Lauf läuft dabei zu Ende. Dazu echte-pi-Tests für `/compact` im Lauf, den geparkten Prompt und `reload`.
    - **Abweichung, offen zur Bestätigung:** Argument-Vervollständigung für Extension-Befehle geht nicht. pi gibt `getArgumentCompletions` weder über RPC noch über die öffentliche Extension-API heraus, also auch nicht über die Bridge (T7.1). Bis pi es anbietet, antwortet der Server mit „keine Vorschläge“; Vorschlag für pi: `pi2web/docs/proposals/rpc-argument-completions.md`. Befehle mit Argumenten selbst funktionieren.

- [x] **T3.3 Extension-UI**
  - **Umfang:** Dialoge (select, confirm, input, editor), notify, Statuszeile, Widgets, `set_editor_text`.
  - **Abnahme:** Test-Extension mit allen Dialogtypen.
  - **Ergebnis:** Die UI las schon pi's RPC-Felder; ergänzt wurde, was RPC nicht liefert (`pi2web/docs/event-adapter.md`, „Extension UI“).
    - Statuszeilen und Widgets: der Adapter merkt sich den letzten Stand je Schlüssel, spielt ihn verbindenden Seiten vor und liefert ihn in `GET /api/agent/:id` (wie Pi Webs State). Start-Meldungen (`notify` vor der ersten Seite) bekommt die erste Seite.
    - Startfehler: Eine Extension, die nicht lädt, beendet pi; die Seite sieht pi's eigene Meldung („Failed to load extension …“, mit Hinweis).
    - **pi-Fehler gefunden:** Ein Dialog in `session_start` lässt sich über RPC nicht beantworten (pi liest stdin erst danach; Antwort beendet pi). Pi2Web lässt so einen Start sofort mit Begründung scheitern statt 30 s zu hängen; Dialoge mit `timeout` werden abgewartet. Fehlerbericht-Entwurf: `pi2web/docs/proposals/rpc-session-start-dialogs.md`.
    - Abnahme: Test-Extension `packages/pi-rpc/src/testing/ui-extension.ts` mit select, confirm, input, editor, notify, setStatus, setWidget, setTitle, setEditorText; `src/chat-ui.e2e.test.ts` bedient alle in der echten UI. Neu laden und wieder sehen prüft bis T4.1 der Server-Test (die Ansicht nach dem Neuladen braucht `/api/sessions/:id`).
    - `setTitle` kommt an, die App behält aber ihren eigenen Fenstertitel (wie in Pi Web).

- [x] **T3.4 Eingabe-Funktionen**
  - **Umfang:** Steer und Follow-up, Queue-Modi, `!`-Bash, Bilder, `@`-Dateien, `#`-Session-Referenzen, Auto-Compaction- und Auto-Retry-Schalter, Abbruch.
  - **Abnahme:** jede Funktion einmal in E2E.
  - **Ergebnis:** Steer, Follow-up und die Schalter sind pi's eigene Befehle; ergänzt wurde, was Pi Webs Server dazu tat (`pi2web/docs/event-adapter.md`, „Input functions“).
    - `#`-Referenzen löst der Server vor dem Senden auf, aus der Session-Datei ohne SDK (`readSessionFile`). Ein später gesendeter Prompt überholt keinen, dessen Zitat noch gelesen wird. Code und Tests sind aus `packages/web/lib/` nach `modules/chat` gezogen; der Browser behält nur Token-Format und Tag-Namen.
    - `!`-Befehle: kein Prompt, solange einer läuft (Steer und Follow-up schon, wie in pi's TUI). `GET /api/agent/:id/bash-output` liefert die abgeschnittene Ausgabe nur, wenn der `bashExecution`-Eintrag der Session genau diesen Pfad nennt, nie über einen Symlink.
    - Bilder werden vor pi geprüft (höchstens 10, gültiges Base64, je ≤ 10 MB); eine Ablehnung lässt den Entwurf im Composer.
    - Queue-Modi (`/api/queue-modes`, Settings › Allgemein): Lesen aus pi's `settings.json`, Schreiben über pi's `set_steering_mode`/`set_follow_up_mode`; pi speichert unter seiner eigenen Sperre, alle offenen Sessions bekommen den Modus sofort. Kein `proper-lockfile`. Die Route stand im API-Vertrag bei T6.6; gebaut hier, weil diese Task die Queue-Modi nennt.
    - Auto-Retry: Die UI hat keinen Schalter (Pi Web auch nicht), sie zeigt pi's Retry-Ereignisse; `set_auto_retry` wird durchgereicht. Der Schalter in der UI ist `/auto-compact`.
    - Abnahme: `src/chat-input.e2e.test.ts` bedient in der echten UI Steer + Follow-up, Settings › Steering mode, `!`-Befehl, Bild, `@`-Datei, `#`-Referenz und `/auto-compact`; was beim Modell ankommt, prüft der Mock. Abbruch: `chat-ui.e2e.test.ts`. Die Dateiliste (`/api/file-index`, T5.1) und die Session-Liste (T4.1) beantwortet der Test im Browser. Dazu `input.integration.test.ts` gegen echtes pi (u. a. Retry nach einem 503 und abgeschaltet ohne Retry).
    - Testhilfen: `modules/chat/src/test-support.ts`, `src/e2e-support.ts`; Mock-Modell kann Bilder und Fehler, Retry wartet 50 ms.

- [x] **T3.5 Modelle, Reasoning, Statistik im Chat**
  - **Umfang:** `get_available_models`, `set_model`, `set_thinking_level`, `get_session_stats`, Kontextanzeige.
  - **Abnahme:** Modellwechsel und Kostenanzeige wie in Pi Web.
  - **Ergebnis:** Modell- und Reasoning-Wahl, Kosten und Kontextanzeige laufen über pi's RPC (`pi2web/docs/event-adapter.md`, „Models, reasoning, statistics“).
    - `GET /api/models` (stand im API-Vertrag bei T6.1; die Auswahl im Chat braucht es jetzt): pi's verfügbare Modelle, eingeschränkt durch `enabledModels`. RPC kennt den Scope nicht, darum ist pi's eigener Resolver portiert (`model-scope.ts`, MIT, in PROVENANCE.md), ohne `minimatch` (Globs `*`, `?`, `**`, `[…]` selbst umgesetzt). Reihenfolge, Startmodell, Reasoning-Stufen und Pins wie in Pi Web.
    - `POST /api/agent/new` übernimmt Modell und Reasoning-Stufe der Leiste; pi's Ablehnung landet als abgelehnter Prompt im Composer.
    - Live-Zustand wie in Pi Web: `contextUsage` (aus `get_session_stats`), `totalActiveMs` (aus der Session-Datei, gecacht nach Größe und Zeitstempel), `isPromptRunning`, `isBashRunning`, `queuedMessages`; auch für den `get_state`-Befehl.
    - Noch nicht über RPC erreichbar (für T6.1 bzw. T7.1 notiert): Anzeigenamen der Provider (die Liste zeigt die Provider-ID), Projekt-`settings.json`, pi's Ladefehler der Modelle, der System-Prompt im Info-Panel.
    - Abnahme: `src/chat-model.e2e.test.ts` wählt in der echten UI ein anderes Modell und „High reasoning“, die Antwort kommt vom gewählten Modell, zeigt ihre Kosten ($0.0140) und der Kopf die Kontextnutzung; der Server meldet Modell und Stufe. Dazu `model.integration.test.ts` gegen echtes pi.

## Phase 4: Sessions

- [x] **T4.1 Session-Dateien ohne SDK lesen**
  - **Portieren:** `lib/session-reader.ts`, `lib/session-list-scanner.ts`, `lib/session-tree.ts` (ohne pi-Import), nach pi's `docs/session-format.md`.
  - **Routen:** `/api/sessions` (Liste), `/api/sessions/[id]`, `/api/sessions/[id]/context`, `/api/sessions/search`.
  - **Abnahme:** Tests mit echten pi-Session-Dateien (v3); die Liste ist so schnell wie in Pi Web.
  - **Ergebnis:** Zwei neue Pakete und das Modul `modules/sessions`; pi's Dateien werden nur gelesen (PLAN §8 E1, E9–E11).
    - `packages/shared`: reine Anzeige-Regeln für Browser und Server (Thinking-Vorschau, Turn-Anker, Tool-Call-Normalisierung, Signaturen, Session-Referenzen, ANSI). Ein Test hält das Paket frei von `node:`-Importen.
    - `packages/session-files`: Suche per ID über die geprüfte Kopfzeile (≤ 64 KiB), ganze Datei mit pi's v1/v2-Migration im Speicher, ein Eintrag per ID ohne große Dateien ganz zu lesen, Cache nach Größe/Zeitstempel, History-Seiten, inkrementeller Listen-Scanner mit Index im Datenverzeichnis von Pi2Web, Projekte und Worktrees, Baum, Statistik, Suche.
    - Routen: `/api/sessions`, `/api/sessions/:id`, `/context`, `/search`, die beiden Eintrags-Routen (Thinking, Tool-Bild) und `/api/agent/running` (zog aus dem Chat-Modul hierher, weil dessen `sessionListVersion` die der Liste sein muss). Liste und Verlauf werden gzip-komprimiert, wenn der Browser es annimmt (in Pi Web tat das Next).
    - Laufende Sessions: Datei plus das, was pi noch nicht geschrieben hat (`get_entries` seit dem letzten Eintrag der Datei); eine neue Session ohne Datei öffnet aus pi allein.
    - Abnahme: `src/sessions.integration.test.ts` gegen echtes pi 1.7.0 (v3-Dateien, live und aus der Datei gleich, Suche, ungeschriebene Session). Der Scanner-Test vergleicht mit pi's eigenem `SessionManager.listAll()`. Geschwindigkeit: 500 Sessions mit je 20 Nachrichten kalt 277 ms, warm 17 ms (`pi2web/docs/measurements.md`); Pi Webs warmer Scan las ebenso nur geänderte Dateien.
    - Die Browser-Tests (`chat-ui`, `chat-input`) laufen jetzt ohne Platzhalter für `/api/sessions`; nach einem Neuladen sind Verlauf, Status und Widget der Extension wieder da.
    - Alte Tests: übernommen oder zugeordnet in `pi2web/docs/tests-takeover.md` („T4.1 (done)“).

- [x] **T4.2 Sidebar-Zustand und Verwaltung**
  - **Routen:** `ui-state` (Pins, Archiv, Projektreihenfolge, Namen, Gelesen), Umbenennen, Löschen, `delete` (mehrere), `stats`, `auto-name`.
  - **Abnahme:** Sidebar voll funktionsfähig.
  - **Ergebnis:** Alle Routen im Modul `modules/sessions` (PLAN §8 E12–E14).
    - `ui-state`: Die Regeln (Normalisieren, Anwenden, Grenzen) liegen jetzt in `packages/shared` (`ui-state.ts`, `ui-state-apply.ts`); Browser und Server wenden dieselben an. Anfragen prüft ein Zod-Schema statt Pi Webs Handparser. Die Datei `session-ui-state.json` liegt im Datenverzeichnis von Pi2Web (`0600`, atomar, Sperrdatei gegen eine zweite Instanz, kaputte Datei wird beiseitegelegt). `/api/agent/running` meldet ihre Revision.
    - Umbenennen über pi (`set_session_name`): läuft die Session, über ihren pi; sonst wird pi kurz gestartet und wieder beendet. pi schreibt, Pi2Web nie in Session-Einträge.
    - Löschen wie Pi Web: Subagents und Side-Chats darunter gehen mit, beim Massenlöschen bleiben laufende Familien stehen; Forks einer gelöschten Session bekommen atomar den nächsten noch vorhandenen Vorfahren (eine Session, die pi gerade ausführt, wird nicht umgeschrieben). pi-Prozesse gelöschter Sessions werden beendet, Pins und Lesezeiten vergessen.
    - `stats`: Tokens, Kosten, Tool-Aufrufe, aktive Zeit, Modell und Thinking je Session, aus der Datei plus `get_entries`; startet nie pi.
    - **Abweichung (mit dem Nutzer entschieden, 2026-12-01):** Der Menüpunkt „Titel erzeugen“ und `/api/sessions/:id/auto-name` entfallen. Stattdessen bekommt jede neue Session beim Start einen Titel aus ihrer ersten Nachricht: ein Einmal-pi (`--mode json -p --no-session`, ohne Tools, Skills, Kontextdateien und MCP, Extensions an; Text über stdin) mit dem Titel-Modell der Einstellung (`/api/sessions/title-settings`, Standard: Modell der Session). Ein Name, den der Nutzer vergibt, gilt immer; der Titel überschreibt nie einen vorhandenen Namen.
    - **Abweichung:** Eine Session, deren Ordner gelöscht ist, lässt sich nicht umbenennen (409 mit Grund): pi öffnet sie nicht. Pi Web schrieb den Namen selbst in die Datei. Abhilfe kommt mit T4.3 (Fork in einen anderen Ordner).
    - Abnahme: `src/sidebar.e2e.test.ts` im echten UI (automatische Titel, Anheften, Umbenennen, Archivieren, Löschen, Neuladen); `src/sessions.integration.test.ts` gegen echtes pi (Umbenennen laufend und ruhend, Titel mit eingestelltem Modell, der Name des Nutzers gilt); Routentests auf dem Fake-pi.
    - Alte Tests: übernommen oder zugeordnet in `pi2web/docs/tests-takeover.md` („T4.2 (done)“).

- [x] **T4.3 Fork, Clone, Baum**
  - **Umfang:** `/api/sessions/[id]/fork` (inkl. Side-Chat und `cwd`), RPC `fork`/`clone`/`get_tree`, Branch-Navigator.
  - „Edit from here“ folgt erst mit T7.2; bis dahin ist der Button deaktiviert mit Hinweis.
  - **Abnahme:** Fork und Clone wie in Pi Web.
  - **Ergebnis:** pi macht jede Kopie selbst, Pi2Web schreibt keine (PLAN §8 E15, E16; `pi2web/docs/event-adapter.md`, „Fork and clone“).
    - Sidebar-Fork (`POST /api/sessions/:id/fork`): ein neuer pi mit `--fork <datei> --session-id <neu>` im Ordner der Quelle; der Name „Titel · 3f9a“ (Regeln aus Pi Web, jetzt in `packages/shared/src/session-fork-name.ts`) geht per `set_session_name` an pi. Die Quelle bleibt unberührt, auch während sie läuft. Der pi der Kopie läuft weiter, die Seite öffnet sie gleich.
    - Fork in einen anderen Ordner (`{ cwd }`, Session mit gelöschtem Ordner): derselbe Weg mit dem Zielordner, wie pi's eigenes Angebot. Damit ist auch die Abweichung aus T4.2 (Umbenennen ohne Ordner) gelöst: erst forken, dann umbenennen. Eine solche Session startet pi nicht mehr: Befehle bekommen `reason: "cwd-missing"` mit dem Ordner, `/api/models?cwd=` ebenso, der Stream bleibt ruhig offen; der Composer bietet „Fork into another folder…“ an.
    - Fork ab Nachricht und `/clone`: pi's RPC `fork`/`clone` auf dem pi der Session; danach führt der Prozessmanager diesen Prozess unter der ID der Kopie (`replaceSession`), die Seiten der Quelle verbinden sich neu. Ein Fork an der ersten Nachricht ergibt eine leere Kopie, die pi mit ihrer ersten Nachricht schreibt.
    - Baum: `/api/sessions/:id` liefert ihn seit T4.1 (Datei plus `get_entries`, gleichwertig zu `get_tree`). Der Branch-Navigator zeigt Zweige und lädt sie zum Lesen; Senden auf einem anderen Zweig als pi's sagt „nur zum Lesen“ und behält den Entwurf, `navigate_tree` wird nicht gesendet. „Edit from here“ ist deaktiviert, der Titel nennt den Grund. Ein Schalter (`packages/web/lib/tree-navigation.ts`) gibt beides mit T7.2 frei.
    - **Abweichungen, offen zur Bestätigung:** Fork ab Nachricht und `/clone` während eines Laufs abgelehnt (pi's Fork bricht den Lauf ab); der Sidebar-Fork kopiert die ganze Datei mit allen Zweigen; `/clone` nur auf pi's aktuellem Zweig; Side-Chats (`{ side: true }`, 501) erst mit T7.3, weil sie die Bridge brauchen.
    - Offen für T7.1: Extension-Befehle, die selbst die Session wechseln (`ctx.newSession`, `ctx.fork`), meldet RPC nicht.
    - Nebenbei: `useAgentSession.ts` gibt Fork-Handler an `hooks/useSessionFork.ts` ab (Zeilenbudget); `processes.ts` gibt Fehler und Umgebung an eigene Dateien ab.
    - Abnahme: `src/fork.e2e.test.ts` in der echten UI (Sidebar-Fork mit Name und Toast, Fork ab Nachricht mit Entwurf im Composer, `/clone`, „Edit from here“ aus); `src/fork.integration.test.ts` gegen echtes pi (beide Forks, Clone, Fork an der ersten Nachricht, ein ablehnender `session_before_fork`-Handler, Fork in einen anderen Ordner); Routentests auf dem Fake-pi.
    - Alte Tests: übernommen oder zugeordnet in `pi2web/docs/tests-takeover.md` („T4.3 (done)“).

- [x] **T4.4 Export (behebt S3)**
  - **Umfang:** `pi --export` bzw. RPC `export_html`; Auslieferung immer mit `Content-Security-Policy: sandbox allow-scripts allow-popups; frame-ancestors 'none'`.
  - **Abnahme:** Test prüft den Header; ein Skript im Export erreicht die API nicht.
  - **Ergebnis:** `GET /api/sessions/:id/export` im Modul `modules/sessions` (`export.ts`, PLAN §8 E17). pi schreibt die Seite, Pi2Web reicht sie nur weiter.
    - `pi --export <datei> <ausgabe>` als Einmal-Prozess (`packages/server/src/pi-once.ts`, `ProcessManager.exportHtml`), derselbe Exporter wie in Pi Web (`exportFromFile`). Kein RPC `export_html`: das bräuchte für eine ruhende Session einen ganzen pi samt Extensions und schreibt dorthin, wohin man es anweist. Der laufende pi einer Session bleibt unberührt; eine Session ohne Ordner lässt sich weiter exportieren.
    - Ausgabe in einen eigenen Ordner pro Anfrage (`mkdtemp`, `0700`), pi läuft darin (keine Projekteinstellungen); die Datei wird mit `O_NOFOLLOW` geöffnet, der Ordner gleich gelöscht und die Datei aus dem offenen Handle gestreamt (nicht ganz in den Speicher). Höchstens 4 Exporte gleichzeitig (sonst 503 mit `Retry-After`), 120 s Zeitlimit, ganze Prozessgruppe wird beendet. Fehler nur im Server-Log, an den Browser „pi could not export the session“.
    - Header: `sandbox allow-scripts allow-popups` und `frame-ancestors 'none'` wie gefordert, dazu `X-Frame-Options: DENY`, `Cache-Control: no-store`, `nosniff`. **Schärfer als die Task, offen zur Bestätigung:** `default-src 'none'` mit nur Inline-Skripten und -Styles und `data:`/`blob:` für Bilder, Schriften und Medien, `base-uri`/`form-action 'none'`. pi's Seite braucht nichts davon (der Browser-Test zählt keine CSP-Meldung), aber ein Skript im Export kann das Transkript nirgendwohin schicken, und entfernte Bilder im Transkript laden nicht (wie S4).
    - Ein Klick aus einem installierten App-Fenster (fremde Navigation ohne Origin) darf den Export öffnen (`navigationPaths`, wie Pi Web); Skript-Anfragen von dort bleiben 403.
    - `contentDisposition` (aus Pi Webs `lib/content-disposition.ts`) liegt jetzt in `packages/server` (`http.ts`), für T5.1 mit.
    - Abnahme: `modules/sessions/src/export.test.ts` (Header, privater Ordner wird gelöscht, Ablehnungen, Symlink an der Ausgabe, Navigation aus der App); `src/export.integration.test.ts` gegen echtes pi (ruhend, laufend, Ordner gelöscht; Markup aus dem Transkript bleibt Daten); `src/export.e2e.test.ts` im echten UI: „Full history“ öffnet pi's Seite, ihre Skripte laufen, aber im opaken Ursprung: `document.cookie` und `localStorage` werfen `SecurityError`, `fetch` auf die API und nach außen scheitert.
    - Alte Tests: übernommen oder zugeordnet in `pi2web/docs/tests-takeover.md` („T4.4 (done)“).

## Phase 5: Projekt und Dateien

- [x] **T5.1 Datei-API**
  - **Portieren:** `app/api/files/[...path]`, `lib/file-*.ts`, Uploads, Vorschauen (DOCX, PDF, SVG mit CSP), Watch.
  - **Entscheiden und dokumentieren:** Bedeutung der Freigabe-Liste (S7). Fehlertexte kurz (B8).
  - **Für Phase 12:** Den Dateizugriff (Lesen, Liste, Upload, Verschieben, Watch) als Paket unter `packages/` bauen, nicht nur in `modules/files`; der Remote-Runner nutzt ihn mit (PLAN.md §7.3).
  - **Abnahme:** übernommene Tests grün, Explorer voll nutzbar.
  - **Ergebnis:** Paket `packages/files` (Prüfung, Liste, Vorschau, Streams, Upload, Ordner/Verschieben/Löschen, Watch, `@`-Index) und Modul `modules/files` mit `/api/files/*` und `/api/file-index` (PLAN §8 E18).
    - **S7, entschieden mit dem Nutzer (2026-12-01):** vereinfachte Liste. Die Wurzeln sind die Ordner der Sessions mit ihren Projekten, die Ordner laufender pi-Prozesse und gewählte Ordner. Gewählte Ordner (ein neuer Session-Ordner ab T5.4, Worktrees ab T5.2, freigegebene Link-Ziele) bleiben über einen Neustart (`file-roots.json`). Dokumentiert als Arbeitsbereich, nicht als Sicherheitsgrenze (`SECURITY.md`): wer angemeldet ist, startet pi überall. Einzelne Dateien außerhalb sind per Pfad lesbar, ohne Analyse des Transkripts. Pi Webs `session-file-references` entfällt. Auf dem Remote-Runner gilt dieselbe Prüfung streng (`readOutsideRoots: false`).
    - **DOCX, entschieden mit dem Nutzer:** mammoth 1.13.0 (Pi Webs Version), begründet in `pi2web/docs/dependencies.md`; die Vorschau darf nichts laden und nichts ausführen.
    - Nur Linux und macOS: Windows-Pfade (Laufwerke, UNC, Groß-/Kleinschreibung) entfallen; Pfade aus der URL werden Segment für Segment dekodiert.
    - Neu gegenüber Pi Web: Jede API-Antwort ist ohne eigene CSP nicht einbettbar (`frame-ancestors 'none'; sandbox`). Dateien sagen deshalb selbst, wer sie einbetten darf: die App und `P2W_FRAME_ANCESTORS`. Dateien werden über den geprüften Handle gelesen; eine FIFO hängt nicht (`O_NONBLOCK`). Fehlertexte nennen keine Serverpfade.
    - Bis T5.2 kommt die Sichtbarkeit nur aus der Namensliste, und der `@`-Index läuft ohne git.
    - `SessionCatalog.shared()`: Sessions- und Dateimodul teilen eine Liste, einen Scan und einen Schreiber des Index.
    - `file-fuzzy` liegt jetzt in `packages/shared`: Browser und Server ranken gleich.
    - Nebenbei: Der Cache-Test in `session-files` wackelte unter Last (Lesen per `Promise.all`), er liest jetzt nacheinander.
    - Abnahme: `src/files.e2e.test.ts` im echten UI (Liste, Ordner und Datei öffnen, Upload, neuer Ordner, Ablehnung außerhalb); Routentests `modules/files/src/*.test.ts`; Pakettests `packages/files/src/*.test.*`.
    - Alte Tests: übernommen oder zugeordnet in `pi2web/docs/tests-takeover.md` („T5.1 (done)“).

- [x] **T5.2 Git und Worktrees (behebt S5)**
  - **Portieren:** `lib/git-*.ts`, `lib/worktree.ts`, `lib/file-tree-visibility.ts`; jeder git-Aufruf über eine gehärtete Funktion.
  - **Für Phase 12:** Die gehärteten Git-Funktionen als Paket unter `packages/`, damit der Remote-Runner sie nutzt (PLAN.md §7.3).
  - **Abnahme:** Test mit präparierter `.git/config` (`core.fsmonitor`) beweist: Es wird nichts ausgeführt.
  - **Ergebnis:** Paket `packages/git` (`runGit`, Status und Diff, Sichtbarkeit im Baum, `@`-Index, Worktrees) und Modul `modules/git` mit `/api/git/status`, `/api/git/diff`, `/api/worktrees` (PLAN §8 E19).
    - Härtung über die Liste der Task hinaus: Ein Versuch zeigte, dass schon `git status` neben `core.fsmonitor` auch einen Filtertreiber aus `.git/config` startet; `worktree add` startet Hooks und Smudge-Filter. Darum werden die Filtertreiber des Repos geleert, Submodule nicht betreten und `GIT_*`-Variablen entfernt. Pi Web ließ den fsmonitor des eigenen Projekts laufen; Pi2Web lässt keinen laufen (nur Geschwindigkeit).
    - **Abweichung, offen zur Bestätigung:** Die Änderungsansicht zeigt Änderungen in Submodulen nicht mehr (`--ignore-submodules=all`); ein Filter, den nur das Repo selbst definiert (nicht git-lfs aus der eigenen Konfiguration), wird nicht angewandt.
    - Projekte gruppiert weiter `packages/session-files` aus git's Dateien, ohne git (T4.1); die Worktree-Liste meldet jeden Worktree als gewählten Ordner (T5.1), so ist er vor seiner ersten Session im Explorer.
    - Fehler: kurze Texte mit `code` (`branch_in_use`, `branch_worktree_missing`, `folder_exists`, `dirty`); git's Meldung nur im Server-Log. Branch-Namen prüft git selbst (`check-ref-format`).
    - Der Explorer bekommt die Sichtbarkeit jetzt von git (`gitHiddenReasons`), der `@`-Index nutzt `git ls-files`.
    - Beim Portieren gefunden und behoben: Die parallelen Zähler für neue Dateien verloren Zeilen (`total += await …`).
    - Nebenbei: Ein Test in `packages/server` wackelte (1 zu 16 endete das Token schon auf der „Manipulation"), jetzt fest.
    - Abnahme: `packages/git/src/run.test.ts`, dazu die übernommenen Tests (`status`, `literal-paths`, `visibility`, `diff-routes`, `worktree`) und `modules/git/src/routes.test.ts`.
    - Alte Tests: übernommen oder zugeordnet in `pi2web/docs/tests-takeover.md` („T5.2 (done)“).

- [x] **T5.3 Terminal: entfällt** (Entscheidung des Nutzers, 2026-12-01)
  - **Erledigt:** Terminal-UI, ihre Tests und die Abhängigkeiten `@xterm/xterm` und `@xterm/addon-fit` aus `pi2web/` entfernt; die Routen `/api/terminal*` stehen in `pi2web/docs/api-contract.md` als entfallen. node-pty kommt nicht hinzu.

- [x] **T5.4 Projektwahl und Kleinteile**
  - **Routen:** `cwd/validate`, `cwd/browse`, `default-cwd`, `home`, `open-in-explorer` (nur Loopback), `file-index`, `project-trust` (über pi's Trust-Mechanismus).
  - **Abnahme:** neue Session in einem neuen Ordner anlegen.
  - **Ergebnis:** Ordner-Routen im Modul `modules/files` (`folder-routes.ts`, `file-manager.ts`). `file-index` kam schon mit T5.1. `project-trust` liegt im neuen Modul `modules/settings`, das Phase 6 ausbaut (PLAN §8 E20).
    - Ein gewählter Ordner (`cwd/validate`) wird gewählter Ordner im Sinn von T5.1, also Datei-Wurzel. Der Ordner-Dialog zeigt jeden Ordner, den der Server-Benutzer lesen kann (Anmeldung = dessen Rechte).
    - **Abweichung:** `cwd/validate` lehnt relative Pfade ab, statt sie gegen den Serverordner aufzulösen; `~` geht weiter.
    - „Im Dateimanager öffnen“ nur, wenn der Server auf Loopback lauscht und die Anfrage einen Loopback-Host nennt; nur Ordner im Datei-Scope. WSL bleibt (Explorer über Interop).
    - **Trust, entschieden mit dem Nutzer (2026-12-01):** Pi2Web liest und schreibt pi's `trust.json` selbst, mit pi's Format und Lock. pi-CLI und Web teilen sich die Entscheidungen. Ein Test liest mit pi's eigener `ProjectTrustStore` gegen; der Integrationstest zeigt, dass pi eine Projekt-Extension erst nach dem Vertrauen über Pi2Web lädt. Nach dem Vertrauen werden die pi-Prozesse im Ordner beendet; ist einer beschäftigt, gibt es 409 `session-busy`.
    - **MCP-Liste im Trust-Dialog, entschieden mit dem Nutzer:** vorerst einfach aus `.pi/mcp.json`, nur Namen, Transport und was ein Wert ausführt oder liest; T6.5 ersetzt sie durch die volle Auswertung.
    - Die Browser-Tests beantworten `cwd/validate` und `file-index` nicht mehr selbst, alles läuft über die echten Routen.
    - Nebenbei: Die Prüfung „Verlauf nach dem Neuladen“ in `src/chat-ui.e2e.test.ts` war leer. Sie traf nur, weil der Temp-Pfad `/tmp/p2w-ui-…` im Explorer „/p2w-ui“ enthielt; mit der echten `/api/home` steht dort `~/project`. Ein reiner Extension-Befehl schreibt nichts in pi's Verlauf. Der Test prüft jetzt, was wirklich bleibt: dieselbe Session, Status und Widget.
    - Abnahme: `src/project-folder.e2e.test.ts` im echten UI (Ordner-Dialog, neuer Ordner, auswählen, erste Nachricht, die Session läuft in dem Ordner); `src/project-trust.integration.test.ts` gegen echtes pi; Routentests `modules/files/src/folder-routes.test.ts`, `modules/settings/src/project-trust.test.ts`.
    - Alte Tests: übernommen oder zugeordnet in `pi2web/docs/tests-takeover.md` („T5.4 (done)“).

## Phase 6: Einstellungen

- [x] **T6.1 Modelle**
  - **Routen:** `models`, `models/enabled`, `models/default`, `models/refresh`, `models-config` (+ catalog, discover, test).
  - **Weg:** Dateien `models.json` und `settings.json`, Kontrollprozess für die Modell-Liste.
  - **Abnahme:** Settings › Modelle wie in Pi Web.
  - **Ergebnis:** Routen im Modul `modules/settings` (`model-routes.ts`, `models-config-routes.ts`), neues Paket `packages/pi-config` für pi's Konfigurationsdateien (PLAN §8 E21–E23).
    - `packages/pi-config`: pi's Datei-Sperre (`<datei>.lock` per mkdir, wie proper-lockfile), `settings.json` (global und Projekt, nur bei vertrautem Ordner, zusammengeführt wie pi's `deepMergeSettings`), `models.json` (nachsichtig gelesen wie pi, atomar mit `0600`, durch einen Link hindurch), dazu der Trust-Store aus T5.4 und pi's Scope-Resolver aus T3.5, die beide hierher umgezogen sind. Schreiben wie pi's SettingsManager: unter pi's Sperre neu lesen, nur die geänderten Schlüssel ersetzen; eine Datei, die pi nicht lesen konnte, wird nie überschrieben.
    - Schalter (`/api/models/enabled`): Pi Webs minimale Bearbeitung von `enabledModels` unverändert portiert (`enabled-models.ts`, Umbenennungen in `enabled-models-rename.ts`), die Muster mit pi's eigenem Resolver aufgelöst. Ein `enabledModels` eines vertrauten Projekts wird angezeigt, nicht beschrieben (409 `project-scope`). Standard-Modell und -Reasoning (`/api/models/default`) wie pi's Ctrl+S.
    - Katalog-Refresh: pi's eigener Befehl `pi update --models`; danach startet der Kontrollprozess neu, verglichen wird pi's Modell-Liste vorher und nachher. Mit `PI_OFFLINE` gar nicht. Zwei Klicks teilen sich einen Lauf.
    - models.json-Editor: Prüfregeln (`model-provider-check`, `model-context`, `model-image-limits`) und models.dev-/Discovery-Logik liegen jetzt in `packages/shared`, Browser und Server prüfen gleich. Nach dem Speichern startet der Kontrollprozess neu.
    - Modelltest und Discovery-Schlüssel über pi selbst (`model-probe.ts`): ein privater Agent-Ordner pro Probe mit nur dem Entwurf, Links auf `auth.json` und den Katalog, Retries aus; pi läuft ohne Tools, Extensions, Skills, Kontextdateien, MCP und Session. Der Test meldet pi's eigene Fehlermeldung (z. B. „No API key found for …“) und erkennt, wenn pi auf ein anderes Modell ausweicht. Der Schlüssel kommt aus `pi auth print-api-key`.
    - `/api/models` (Chat) bekommt die Provider-Namen aus models.json, die Einstellungen eines vertrauten Projekts und den Ladefehler von models.json (`modelError`).
    - **Abweichungen, offen zur Bestätigung:** (1) Eingebaute Provider heißen in den Listen mit ihrer ID (pi's Anzeigenamen sind über RPC nicht erreichbar); models.json-Provider mit ihrem `name`. (2) Nach einem Speichern von models.json oder einem Katalog-Refresh sehen offene Sessions die Änderung erst nach `/reload` oder ihrem nächsten Start (pi liest beides beim Start); Pi Web sah sie bei der nächsten Modellwahl. (3) Der Katalog-Refresh holt immer alle Provider (pi's Befehl kennt keinen einzelnen). (4) Der Modelltest meldet keinen HTTP-Status (pi gibt ihn nicht aus) und kann Provider aus Extensions nicht testen (wie Pi Web). (5) Discovery folgt keiner Weiterleitung (der Schlüssel ginge mit).
    - Abnahme: `modules/settings/src/models.test.ts` (Fake-pi: Schalter, Projekt-Scope, Defaults, Refresh, Editor, models.dev, Discovery, Test), `models-settings.integration.test.ts` gegen echtes pi (Modelltest gegen das Mock-Modell, Schlüssel aus pi, gespeicherte models.json in pi's Liste, Schalter im Selector), `packages/pi-config/src/config-files.test.ts`; Pi Webs Regeltests übernommen, der Provider-Check prüft weiter gegen das echte pi (`pi --list-models`).
    - Alte Tests: übernommen oder zugeordnet in `pi2web/docs/tests-takeover.md` („T6.1 (done)“).

- [x] **T6.2 Anmeldung bei Providern** (verschoben hinter T7.1, Entscheidung des Nutzers 2026-12-02)
  - **Zuerst:** Machbarkeit prüfen, OAuth- und Gerätecode-Login über `pi auth login --no-browser` zu streamen. ⛳ Bei Lücken dem Nutzer berichten.
  - **Routen:** `auth/api-key`, `auth/login`, `auth/logout`, `auth/providers`, `provider-usage`.
  - **Abnahme:** Login mit API-Key und einem OAuth-Provider.
  - **Machbarkeit (2026-12-02), gegen pi 1.7.0 geprüft:**
    - `pi auth login` (auch `--api-key`) verweigert ohne Terminal (`stdin`/`stdout` kein TTY). In einem Pseudo-Terminal (`script`, Linux und macOS) läuft es: API-Key gespeichert, Gerätecode und URL als Text („Open … and enter code: …“). Ohne node-pty, aber nur über das Parsen von Menschentext.
    - `pi auth logout`, `pi auth check --json`, `pi auth print-api-key` gehen ohne Terminal.
    - **Lücke:** Kein Befehl listet die Provider mit Anzeigename, Login-Art (OAuth, API-Key, beides) und Status; `pi auth check` antwortet nur je Provider, die IDs stehen nur in einer Fehlermeldung. RPC hat keinen Login.
    - Die Bridge (T7.1) kommt an `ctx.modelRegistry` (Namen, `getProviderAuthStatus`, `getProvider().auth`). Vorschlag an pi: `pi2web/docs/proposals/cli-auth-json.md` (`pi auth providers --json`, `pi auth login --json`).
    - **Entscheidung:** T6.2 direkt nach T7.1 umsetzen (Liste über die Bridge, Login über `pi auth login` im Pseudo-Terminal). Bis dahin antworten `/api/auth/*` mit 404, Settings › Modelle zeigt keine Anmelde-Liste.
  - **Ergebnis:** `modules/settings/src/auth/` und `packages/bridge/src/auth.ts` (PLAN §8 E30).
    - Liste (`/api/auth/providers`): Bridge-Methode `auth.providers` im Kontrollprozess. pi's `ModelRegistry` hat keine Provider-Liste; die Bridge nimmt die Provider aller Modelltypen (Chat, Classifier, Bild) und die von Extensions registrierten, je mit Anzeigename, Login-Arten, OAuth-Name und Auth-Status. Die Art der gespeicherten Zugangsangabe kommt aus auth.json (nur `type`). Die Listen baut Pi Webs `provider-listing` (jetzt in `packages/shared`, das Web-Paket exportiert sie weiter).
    - Konto-Login (`GET/POST /api/auth/login/:provider`): `pi auth login <id>` unter `script` (`spawnCli` mit `terminal`); `login-output.ts` liest pi's Text als Pi Webs Ereignisse (`auth` mit URL und Hinweisen, `device_code`, `prompt_request`, `select_request`, `progress`, Ende aus Exit-Code und „Logged in …“); eine Frage gilt erst als vollständig, wenn die Ausgabe 200 ms ruht. Die eingefügte Antwort geht als eine Zeile in pi's Frage; pi prüft sie selbst (Test: „OAuth state mismatch“ kommt als Fehler an).
    - API-Key (`POST/DELETE /api/auth/api-key/:provider`): `pi auth login <id> --api-key`, der Schlüssel in pi's verdeckte Eingabe; fragt pi nach der Methode, wird „API key“/„Bearer token“ gewählt; jede weitere Frage bricht mit dem Hinweis auf das Terminal ab. Entfernen und Abmelden über `pi auth logout` nach Prüfung des Typs (409 wie in Pi Web).
    - Nutzung (`/api/provider-usage/query`): Bridge-Methode `auth.usage`, die Anfrage läuft in pi (Zugang verlässt pi nicht), Pi Webs Normalisierer unverändert in `usage-normalize.ts`.
    - **Abweichungen, offen zur Bestätigung:** (1) Provider, die weder Modelle haben noch von einer Extension registriert sind (z. B. ein dynamischer Katalog, der vor dem Login leer ist), fehlen in der Liste. (2) Der Login liest pi's Menschentext; ändert pi ihn, passt `login-output.ts` (Vorschlag an pi bleibt `cli-auth-json.md`). (3) llama.cpp lässt sich hier nicht einrichten (pi's CLI hat keinen API-Key-Login dafür, Pi Web rief den SDK-Login mit der Router-URL); es bleibt models.json. (4) Der Gerätecode kommt ohne Intervall und Ablaufzeit (pi druckt sie nicht). (5) Braucht `script` auf dem Server (README).
    - Nach einer Änderung der Zugangsangaben startet der Kontrollprozess neu; Liste und Nutzung warten bis zu 10 s auf seine Bridge statt sofort 503. Dabei fiel ein Wettlauf in T7.1 auf: eine Anfrage direkt nach dem `welcome` konnte im selben Datenblock ankommen und vor den Handlern gelesen werden („Unknown bridge request“). Die Bridge registriert ihre Handler jetzt vor dem Öffnen des Kanals (`connectPeer(…, register)`), der Server ebenso; Test in `bridge-host.test.ts`.
    - Abnahme: E2E „Settings › Models“ in `src/settings.e2e.test.ts` (gespeicherter Schlüssel in der Liste, Konto-Provider im Hinzufügen-Dialog); `modules/settings/src/auth/auth.integration.test.ts` gegen echtes pi (Listen, API-Key von pi gespeichert und entfernt, abgelehnte Eingaben, Konto-Login bis zur URL und pi's Antwort auf eine falsche Adresse, Abbruch beim Schließen, Nutzung ohne Zugang), `login-output.test.ts` (aufgezeichnete Ausgaben von pi 1.7), `packages/bridge/src/auth.test.ts`, `usage-normalize.test.mjs`.
    - Alte Tests: `pi2web/docs/tests-takeover.md` („T6.2 (done)“).

- [x] **T6.3 Skills**
  - **Routen:** `skills`, `skills/content`, `skills/install` (mit `skills@<feste Version>` und `--` vor der Eingabe, S8), `skills/search`, `skills/update`.
  - **Abnahme:** Installieren und Deaktivieren.
  - **Ergebnis:** Routen im Modul `modules/settings` (`skill-routes.ts` u. a.; PLAN §8 E24, E25).
    - Liste: pi selbst findet die Skills. Ein kurzlebiger pi im Ordner (`ProcessManager.inspect`: `--no-session`, ohne Extensions, MCP, Kontextdateien; `--no-approve`, wenn pi den Ordner nicht vertraut) beantwortet `get_commands`; dessen `skill:`-Einträge nennen Datei und Scope. Herkunft und Version aus den Lock-Dateien der skills-CLI (Pi Webs `skill-lock.ts`).
    - Schalter `disable-model-invocation`: Pi Webs Zeilen-Edit im Frontmatter (js-yaml statt pi's Parser, der Test prüft gegen pi's eigenen). Bearbeitet werden nur Dateien, die eine Liste genannt hat (statt Pi Webs Wurzel-Liste).
    - Inhalt und Dokumente eines Skills: nur im Ordner des Skills nach Links, Markdown, reguläre Datei bis 1 MiB.
    - Installieren und Aktualisieren: `npx --yes skills@1.9.0 add … -- <quelle>`, ohne Shell, ohne `P2W_*`/`PI_WEB_*` in der Umgebung, Zeitlimit 120 s, ganze Prozessgruppe. Projekt-Installation nur in einem Ordner, den pi vertraut.
    - Suche über die skills.sh-API, Update-Prüfung über GitHub bzw. skills.sh.
    - **Abweichungen, offen zur Bestätigung:** (1) `diagnostics` bleibt leer (RPC meldet pi's Ladefehler von Skills nicht). (2) Kein Fallback auf `npx skills find`, wenn skills.sh nicht antwortet, und kein git-Fallback bei einem GitHub-Rate-Limit: beides wird gemeldet (mit dem Hinweis auf `GITHUB_TOKEN`).
    - Abnahme: `modules/settings/src/skills.integration.test.ts` gegen echtes pi (Liste, Projekt-Skills erst mit Vertrauen, Schalter, Dokumente, Symlink aus dem Ordner 403), `skills.test.ts` (Installieren mit `--`, Projekt nur mit Vertrauen, Suche, Prüfung), übernommene Regeltests.
    - Alte Tests: `pi2web/docs/tests-takeover.md` („T6.3 (done)“).

- [x] **T6.4 Plugins**
  - **Umfang:** `plugins`, `plugins/check` über `pi install`, `pi update`, `pi remove`.
  - **Abnahme:** Paket installieren und entfernen.
  - **Ergebnis:** Routen im Modul `modules/settings` (`plugin-routes.ts` u. a.; PLAN §8 E26).
    - Liste: Welche Pakete gelten und wo sie liegen, sagt pi (`pi list`, mit `--approve`/`--no-approve` nach pi's gespeichertem Trust); die Einträge (Filter, ausgeschaltet) stehen in den Settings-Dateien. Stimmt `pi list` nicht Eintrag für Eintrag mit den Settings überein, gilt keiner seiner Pfade. Projekt-Pakete nur in einem Ordner, den pi vertraut.
    - Was ein Paket enthält, zählt Pi2Web nach pi's dokumentiertem Paketformat selbst, nur lesend, ohne Code auszuführen (`plugin-resources.ts`): `pi`-Manifest in package.json (Pfade, Globs, `!`), sonst die Standardordner; darüber die Filter des Settings-Eintrags (`[]`, `!glob`, `+pfad`, `-pfad`, `autoload: false`), ein Projekt-Eintrag ersetzt den globalen desselben Pakets wie in pi. Dazu die Top-Level-Extensions (`extensions/` im Agent- bzw. `.pi`-Ordner und die Pfade aus `extensions`).
    - Installieren, Entfernen, Aktualisieren: pi's CLI (`pi install|remove [-l]`, `pi update --extension <quelle>` bzw. `--extensions`, nie pi selbst), eine Änderung nach der anderen, Zeitlimit 10 min; danach startet der Kontrollprozess neu. pi's Fehlermeldung (erste Zeile, ≤ 300 Zeichen) geht an die Seite.
    - Ein- und Ausschalten (einzeln und „alle“): Pi Webs Regel auf `packages` in settings.json, geschrieben über `packages/pi-config` (`modifySettingsFile`: pi's Sperre, neu gelesen, nur `packages` ersetzt; kaputte Datei bleibt unberührt und wird gemeldet). „Alle ausschalten“ lässt gefilterte Pakete stehen und sagt warum.
    - Update-Prüfung wie pi entscheidet: npm über pi's `npmCommand` im Ordner (`npm view --json -- <spec> version`, Bereich beachtet), git über den gehärteten `runGit` in pi's Klon (`ls-remote` gegen den Upstream). Gepinnte und lokale Pakete werden nicht geprüft, mit `PI_OFFLINE` gar nicht.
    - **Abweichungen, offen zur Bestätigung:** (1) Die Zählung folgt pi's Paketformat, ist aber nicht pi's eigener Resolver: Globs über Node (`path.matchesGlob`, `fs.globSync`) statt minimatch, `.gitignore`/`.ignore` in Paketordnern werden nicht beachtet, höchstens 20 000 Verzeichniseinträge je Paket. pi lädt dabei nichts anders, nur die Anzeige könnte in Randfällen abweichen. (2) Aktualisieren eines Pakets nach Quelle aktualisiert es in beiden Scopes, wenn es dort gleich heißt (pi's Verhalten). (3) Workflow-Knoten in Paketen (`workflowNodes`) erst mit T9.2.
    - Abnahme: `modules/settings/src/plugins.integration.test.ts` gegen echtes pi (lokales Paket installieren, Inhalt, aus/an in settings.json, Prüfung, entfernen; Filter, „alle aus“, Projekt erst mit Vertrauen, ersetzt den globalen Eintrag), `plugins.test.ts` (Zählung, Quellen, `pi list`-Text, Update-Prüfung, Schalter).
    - Alte Tests: `pi2web/docs/tests-takeover.md` („T6.4 (done)“).

- [x] **T6.5 MCP**
  - **Routen:** `mcp`, `mcp/test`, `mcp/sign-in*`.
  - **Portieren:** Import-Parser und Formulare unverändert.
  - **Weg:** `mcp.json`-Schreiben, Test und Sign-in über `pi mcp …`; Lücken als Liste für pi-Feature-Requests.
  - **Abnahme:** Server hinzufügen, testen, anmelden.
  - **Ergebnis:** Modul `modules/settings/src/mcp/` (PLAN §8 E27); Formulare und Panel unverändert.
    - Import-Parser, Maskierung (`mcp-secrets`) und die Werte-Regel liegen jetzt in `packages/shared`, ebenso die API-Typen von Trust und MCP (`mcp-api-types`, `mcp-api-responses`): Seite und Server lesen eine Einfügung mit demselben Code. Das Web-Paket exportiert sie weiter.
    - Übersicht nur aus Dateien (Pi Webs `mcp-config-read`): beide `mcp.json` einzeln gelesen, die Projektdatei nur über die Link-Regel im Datei-Scope (höchstens 1 MiB, 200 Server), jeder Eintrag mit pi's Validator (portiert, `validate.ts`) und den Ablehnungen des Loaders; Overrides wie pi; keine Werte, Geheimnisse maskiert, die Befehle eines nicht vertrauten Projekts im Klartext (das, was Vertrauen ausführt). Der Trust-Dialog nutzt dieselbe Liste (ersetzt T5.4s einfache Liste).
    - Schreiben (Pi Webs `mcp-config-file`): pi's Edit-Semantik byte-genau, pi's Sperre, atomar durch Links, `0600` global; ein kaputter Eintrag bleibt unberührt. Schalter einzeln und gesammelt, Exposure, Override im Projekt, Entfernen mit 60 s Undo, Hinzufügen mit erneutem Parsen der Einfügung, Trust eines frischen Ordners im selben Schritt (`trust-fresh.ts`, `TrustStore.untrust` für den Rückweg).
    - Test: pi verbindet genau den einen Eintrag (`pi mcp list --json` in einem privaten Agent-Ordner mit Links auf `mcp-auth.json`, `auth.json`, `models.json`), im Ordner des Panels; Literale werden in Fehler und stderr maskiert.
    - Anmelden: `pi mcp login` ohne Terminal; die Anmelde-URL kommt aus pi's Ausgabe, eine eingefügte Redirect-Adresse wird geprüft (Callback, `state`, `code` bzw. Ablehnung) und an pi's eigenen Loopback-Callback gegeben; pi speichert die Tokens. Ein wirkungsloses `xdg-open`/`open` vorn im `PATH`, damit pi keinen Browser auf dem Server öffnet. Abmelden über `pi mcp logout`. Lange CLI-Befehle laufen über `ProcessManager.spawnCli` und werden beim Beenden gestoppt.
    - Code-mode-Einstellungen (`codemode-settings.ts`) gelesen für die Übersicht; T6.6 schreibt sie.
    - Lücken für pi: `pi2web/docs/proposals/cli-mcp-json.md` (ein Server testen, Tool-Details, Login mit JSON und ohne Browser, Schalter per CLI, MCP-Status über RPC).
    - **Abweichungen, offen zur Bestätigung:** (1) Status nur aus Test und Anmeldung; was offene Sessions sehen, kommt erst mit der Bridge (T7.1), `hostInactive` fehlt. (2) Code mode's Sandbox-Status ist immer „nicht geprüft“ (Pi2Web hat keine eigene Sandbox zum Selbsttest). (3) Der Test nennt Tools ohne Beschreibung, `readOnly` und `serverInfo` (pi meldet sie nicht). (4) Die Variable, die nie in einen Eintrag darf, ist `P2W_PASSWORD` statt `PI_WEB_PASSWORD`; einen Betreiber-Schalter `PI_WEB_DISABLE_MCP` gibt es nicht. (5) Keine Warteschlange für Tests mit `!command`, höchstens 4 gleichzeitig. (6) Beim Test liegt pi's Sperre für den Token-Refresh im temporären Agent-Ordner. (7) Die Built-in-Schalter (`-builtin:mcp` usw.) werden mit Node-Globs gelesen, nicht mit pi's Resolver.
    - Abnahme: `modules/settings/src/mcp/mcp.integration.test.ts` gegen echtes pi (Hinzufügen, Übersicht, Test eines stdio-Servers, Schalter, Exposure, Entfernen und Undo, Projekt nur mit Vertrauen, Override; Anmelden gegen einen lokalen OAuth-Server über eine eingefügte Adresse, Abmelden; Vertragstest: pi's Loader lehnt genau ab, was die Liste ablehnt), `mcp.test.ts`.
    - Alte Tests: `pi2web/docs/tests-takeover.md` („T6.5 (done)“).

- [x] **T6.6 Allgemein**
  - **Routen:** `http-proxy`, `queue-modes`, `notices`, `tools/settings`, `subagents/settings`, `web-auth`, `app-update` (eigenes Paket statt agegr, behebt B4).
  - **Aus T4.2:** Auswahl des Titel-Modells für automatische Session-Titel (Route `/api/sessions/title-settings` gibt es schon; Standard: Modell der Session).
  - **Abnahme:** Settings › Allgemein komplett.
  - **Ergebnis:** `modules/settings/src/general-routes.ts` u. a. (PLAN §8 E28). `queue-modes` (T3.4) und `web-auth` (T1.3) gab es schon.
    - Proxy, Hinweise, Tools (eingebaute Tools, Code mode, `codemode.mode`, `codemode.inlineBudget`): pi's globale settings.json über `packages/pi-config` (pi's Sperre, nur der geänderte Schlüssel; pi's Migration von `showCacheMissNotices`). Subagent-Schalter und -Limit in Pi Webs `<agent dir>/agents/settings.json` (0600, atomar), damit sie übernommen werden.
    - App-Update (B4): fragt npm nach Pi2Webs eigenem Paket laut package.json, solange es privat ist gar nicht.
    - Transkript-Hinweise (Cache-Miss, Cache-Warming, Kosten von Zusammenfassungen, verworfenes Reasoning): fehlten in Pi2Web bisher ganz. Die Ableitung (Pi Webs `transcript-notices-server`, pi's `cache-stats`) liegt in `packages/session-files/src/notices.ts`; Verlauf und Seiten tragen sie, der Live-Stream hängt sie an das `message_end` des Assistenten (`modules/chat/src/live-notices.ts`, Zustand aus der Datei und den Ereignissen). Die Typen liegen jetzt in `packages/shared`.
    - Titel-Modell: Auswahl in Settings › Allgemein (`TitleModelSetting.tsx`), „Modell der Session“ als Standard. Der PowerShell-Schalter ist aus der Seite entfernt.
    - **Abweichungen, offen zur Bestätigung:** (1) `httpProxy` wirkt wie in pi auf pi's eigene HTTP-Clients; Pi2Webs eigene Anfragen (models.dev, skills.sh, npm, GitHub) nehmen den Proxy aus der Server-Umgebung, nicht aus der Einstellung (Pi Web setzte ihn auch für den eigenen Prozess). (2) Der npm-Name `pi2web` gehört bereits einem anderen Projekt (sxwxs/pi2web, „Secure remote web client server for Pi coding agent“, seit 2026-07); die Update-Prüfung fragt erst, wenn das Paket veröffentlicht ist, und unter dem Namen in package.json. Der Paketname muss vor T11.2 entschieden werden. (3) Live-Hinweise rechnen ab dem, was die Datei beim Start des Prozesses hielt; Cache-Warming-Einträge, die pi während eines Laufs schreibt, zählen erst im Verlauf.
    - Abnahme: `modules/settings/src/general.test.ts`, `packages/session-files/src/notices.test.ts`, `modules/sessions/src/routes.test.ts` (Hinweise im Verlauf, Schalter ändert den Snapshot).
    - Alte Tests: `pi2web/docs/tests-takeover.md` („T6.6 (done)“).

## Phase 7: Bridge-Extension

- [x] **T7.1 Bridge-Gerüst und Kanal**
  - **Umfang:**
    - `packages/bridge` als pi-Extension, beim Start per `--extension` geladen.
    - Kanal zum Server über Unix-Socket mit Geheimnis pro Prozess.
    - Nur die öffentliche Extension-API.
  - **Abnahme:** Roundtrip-Test Extension ↔ Server.
  - **Ergebnis:** `packages/bridge` (Extension, Protokoll, Kanal) und `packages/server/src/bridge-host.ts` (PLAN §8 E29).
    - Die Extension (`index.ts`) nutzt nur `pi.on("session_start" | "session_shutdown")` und den `ctx` der Session; ihre Typen stehen in `pi-api.ts` (kein pi-Paket als Abhängigkeit). Sie hat keine Abhängigkeiten, pi lädt sie aus dem Quelltext. Ohne die Variablen des Servers tut sie nichts.
    - Kanal (`channel.ts`, beide Seiten): LF-getrennte JSON-Datensätze, Anfragen mit ID und Zeitlimit in beide Richtungen, Events; Handshake `hello`/`welcome`. Pro Extension-Instanz eine Verbindung: pi ersetzt die Instanz bei neuer, geforkter, fortgesetzter Session und `/reload`, die neue verbindet sich mit demselben Schlüssel neu (geprüft mit `new_session`).
    - Schlüssel per Datei statt Umgebung (Prototyp: `/proc/<pid>/environ` zeigt die Start-Umgebung jedem Prozess desselben Nutzers, auch einem Bash-Tool). Die Extension liest und löscht die Datei beim Laden.
    - pi liest RPC erst nach `session_start`, und die Extension wartet dort auf den Handshake: Wenn pi die erste Anfrage beantwortet, steht der Kanal schon.
    - `ProcessManager` gibt jedem Session- und dem Kontrollprozess einen Schlüssel (`bridge`-Option), `SessionProcess.bridge` ist der Kanal; Prozessende löscht ihn. `status()` meldet `bridge`. `realPiTestApp` lädt die Bridge wie der Server, alle Integrationstests laufen also mit ihr.
    - Erster Nutzer: der System-Prompt im Session-State (`GET /api/agent/:id`, `get_state`, `/api/sessions/:id/state`), den RPC nicht meldet; damit füllt sich das System-Prompt-Panel der UI wieder (Lücke aus T3.5).
    - Abnahme: `packages/bridge/src/channel.test.ts`, `config.test.ts`, `packages/server/src/bridge-host.test.ts` (Roundtrip Server → Bridge und Bridge → Server mit dem Code der Extension, falsche/zweite/alte Schlüssel, kaputte Hellos, Zeitlimit), `bridge.integration.test.ts` gegen echtes pi (verbunden bei Bereitschaft, System-Prompt, kein `P2W_*` für `bash`, Neuverbindung nach `new_session`, Kontrollprozess), `chat.integration.test.ts` (System-Prompt im State).

- [x] **T6.2 (verschoben, siehe Phase 6)** direkt nach T7.1.

- [x] **T7.2 Tree-Navigation („Edit from here“)**
  - **Umfang:** Bridge-Befehl für `navigate_tree`; UI-Knopf aus T4.3 freischalten.
  - **Abnahme:** In-Session-Zweig wie in Pi Web.
  - **Ergebnis:** `modules/chat/src/tree.ts`, `packages/bridge/src/commands.ts` (PLAN §8 E31).
    - pi gibt `navigateTree` nur dem Kontext eines Befehls. Die Bridge registriert deshalb einen Befehl `/pi2web-bridge`. `navigate_tree` an `POST /api/agent/:id` bereitet den Wechsel über den Kanal vor (Token), schickt den Befehl mit dem Token als RPC-Prompt (pi antwortet erst, wenn der Befehl fertig ist) und liest das Ergebnis über den Kanal. Antwort wie in Pi Web: `{ cancelled }`; pi's Ablehnung (z. B. „Entry … not found“) geht als 400 an die Seite.
    - Abgelehnt, solange die Session arbeitet (409); während des Wechsels hält der Adapter andere Befehle an. Ohne verbundene Bridge 503.
    - Der Befehl steht nicht in `get_commands` und lässt sich aus dem Composer nicht senden. Vorbereitet wird nur, wenn pi den Namen eindeutig auflöst, damit der Token-Prompt nie beim Modell landet.
    - Web: der Schalter aus T4.3 (`lib/tree-navigation.ts`) ist entfernt, Pi Webs Code wieder hergestellt („Edit from here“, Weiterschreiben eines anderen Zweigs über den Branch-Navigator).
    - #1715 (Modell auf einem neu gesendeten Zweig): pi 1.7 hält das Modell mit jeder Antwort fest und liest es beim Fortsetzen von dort; Pi Webs eigenes `model_change` vor dem Lauf entfällt (Test).
    - **Abweichung, offen zur Bestätigung:** Wie in Pi Web ohne Zusammenfassung des verlassenen Zweigs (`summarize` sendet die Seite nicht).
    - Abnahme: `src/tree.integration.test.ts` gegen echtes pi (Wechsel, neuer Zweig, zurück, unbekannter Eintrag, `session_before_tree` sagt ab, Modell nach dem Fortsetzen, Befehl versteckt und abgelehnt), `src/tree.e2e.test.ts` im echten UI („Edit from here“ verzweigt in derselben Session, der alte Zweig bleibt), `packages/bridge/src/commands.test.ts`.
    - Alte Tests: `pi2web/docs/tests-takeover.md` („T7.2 (done)“).

- [x] **T7.3 Subagents und Side-Chats**
  - **Portieren:** `lib/subagent*.ts` und `lib/side-session.ts` in die Bridge; Agents-Streifen und Subagent-Tab bekommen Events über den Kanal.
  - **Abnahme:** übernommene Subagent-Tests grün.
  - **Stand (Teil 1, Side-Chats):** `modules/sessions/src/side.ts`, `packages/bridge/src/side.ts`, `packages/server/src/session-relation.ts`, `packages/shared/src/side-chat.ts` (PLAN §8 E32).
    - `{ side: true, name? }` an `POST /api/sessions/:id/fork`: pi kopiert die Session (`--fork`), die Kopie wird auf den aktiven Eintrag des Eltern-pi bewegt, wenn der nicht das Dateiende ist (Bridge-Aktion aus T7.2, jetzt `packages/server/src/bridge-action.ts`), dann schreibt ihre Bridge Name, Side-Eintrag und Grenz-Nachricht; ihr pi wird gestoppt.
    - Jeder Start einer Session liest ihre Beziehung aus der eigenen Datei: ein Side-Chat läuft mit `--tools` aus seinem Eintrag und `--no-mcp`. Pi Web las die Werkzeuge aus dem Transkript; hier stehen sie im Side-Eintrag (zusätzliches Feld `tools`, Pi Webs Leser ignorieren es).
    - Die erste Frage benennt den Side-Chat (Chat-Modul, `side-name.ts`). Web unverändert bis auf die gemeinsamen Konstanten (`session-family.ts` exportiert sie aus `packages/shared`).
    - Nebenbei: `SessionProcess` in eigener Datei (Zeilenbudget); `makeRoom` zählt die startende Session nicht mehr mit (das Lesen der Beziehung verschiebt den Start um einen Tick).
    - **Abweichungen, offen zur Bestätigung:** (1) Die Kopie enthält alle Zweige der Datei (`--fork`), nicht nur den aktiven, wie beim Sidebar-Fork (T4.3). (2) ~~Werkzeug-Pins des Eltern-pi (Read-only, Chat only) gibt es erst mit T7.4; bis dahin zählen seine aktiven Werkzeuge.~~ Mit T7.4 erledigt: Die aktiven Werkzeuge des Eltern-pi spiegeln seinen Pin; ein Side-Chat eines Chat-only-Elternteils ist Chat only. (3) T7.3 wird in zwei Commits geliefert (Side-Chats, dann Subagents), weil der Subagent-Teil groß ist.
    - Abnahme: `src/side.integration.test.ts` (echtes pi), `src/side.e2e.test.ts` (echte UI: `/side`).
  - **Ergebnis (Teil 2, Subagents):** neues Modul `modules/subagents/` (Profile, Läufe, Werkzeug-Aufrufe), `packages/bridge/src/subagents.ts`, `packages/shared/src/subagent.ts`, `packages/server/src/prompt-files.ts` (PLAN §8 E33).
    - Ein Subagent ist eine eigene Session mit eigenem `pi --mode rpc`, gestartet vom ProcessManager: er zählt gegen das Prozesslimit, steht in der Sidebar und öffnet als Chat. Der Server schreibt seine Datei vor dem Start (Kopf mit `parentSession`, Name, `pi-web:subagent` mit Ressourcen-Snapshot, Status `queued`), im Ordner der Eltern-Datei, `wx`, 0600.
    - Jeder Start liest den Snapshot (Beziehungs-Hook aus Teil 1) und macht daraus pi-Optionen: `--tools`/`--no-builtin-tools`/`--no-tools`, `--exclude-tools` der drei Steuer-Werkzeuge, `--no-skills`, `--no-extensions`, `--no-mcp`, Prompt-Dateien für `--system-prompt`/`--append-system-prompt` (Ordner 0700, Dateien 0600, beim Prozessende gelöscht). Ein wieder geöffneter Child behält so seine Grenzen.
    - Die Bridge registriert `Agent`, `get_subagent_result` und `steer_subagent` (`model-only`), wenn der Server es erlaubt (Settings-Schalter an, kein Side-Chat oder Subagent, nicht der Control-Prozess). Jeder Aufruf ist eine Anfrage an den Server; Stop im Eltern-Chat schickt `subagent.cancel`.
    - Status- und Ergebnis-Einträge schreibt die Bridge des Childs; ein Hintergrund-Ergebnis geht als pi-Follow-up mit `triggerTurn` an den Eltern-pi (ein gestoppter Eltern-pi wird dafür gestartet). Höchstens `maxConcurrent` Läufe gleichzeitig, der Rest wartet in einer Schlange.
    - Profile: `GET/PUT/PATCH/DELETE /api/subagents/profiles` (Built-ins general-purpose, explore, plan; global `<agent dir>/agents/*.md`, Projekt `.pi/agents/*.md` nur in vertrauten Ordnern). Ein Speichern ist eine minimale Änderung: fremde Schlüssel und `ext:`-Selektoren bleiben, kaputte Frontmatter wird nie überschrieben. Built-ins werden per Name in `agents/settings.json` (`disabledBuiltIns`) abgeschaltet.
    - Sidebar: ein Child mit Status `running`/`queued` ohne laufenden Lauf liest sich `interrupted`; laufende Children halten ihren Eltern-Chat beschäftigt (Liste, Lease).
    - Test-LLM: `startMockLlm` kann Werkzeug-Aufrufe antworten (`{ toolCalls }`).
    - **Abweichungen, offen zur Bestätigung:**
      1. Nicht portiert: Worktree-Isolation, `input_files`, Code mode in Children, das Eingrenzen per `ext:`-Selektor und per `skills:`/`extensions:`-Liste (samt Vorladen benannter Skills), das `max_turns`-Limit, `inherit_context`, `persist_session`. Profile lesen und speichern diese Felder, Läufe ignorieren sie: Ein Profil schaltet Skills, Extensions und MCP nur ganz an oder aus (`mcp: on` geht); mit `ext:`-Selektoren bekommt ein Child keine Werkzeuge seiner Extensions.
      2. Ein Bericht an einen laufenden Eltern-pi kommt als pi-Follow-up nach dessen Lauf, nicht bei `turn_end` hineingesteuert.
      3. Ein Child läuft mit der Vertrauensentscheidung seines Ordners (wie jede Session); Projekt-Profile nur in vertrauten Ordnern.
      4. Die Kandidaten im „not found“-Text kommen aus der Session-Liste.
      5. Eine Aufgabe, die mit `/` beginnt, bekommt das Präfix `Task: ` (nie ein Befehl oder eine Vorlage).
      6. Die Behandlung einer Alt-Extension `pi-subagents` mit denselben Werkzeugnamen fehlt (pi meldet den Namenskonflikt selbst).
      7. `/api/subagents/:id` (GET Zustand, POST steer/abort) entfällt: kein Client ruft es auf; der Child-Chat nutzt `/api/agent/:id`.
      8. Der Ergebnistext hat keine `context_edit`-Projektion.
    - Abnahme: `modules/subagents/src/*.test.ts`, `packages/bridge/src/subagents.test.ts`, `packages/shared/src/subagent.test.ts`, `packages/server/src/session-relation.test.ts`, `src/subagents.integration.test.ts` (echtes pi: Schalter aus, Vordergrund mit Profil-Werkzeugen und Ergebnis, Hintergrund-Bericht und Abholen, fremde Session, Stop, Schlange), `src/subagents.e2e.test.ts` (echte UI: Seitenleiste des Subagenten).

- [x] **T7.4 Werkzeug-Freigabe (neu, Unterscheidungsmerkmal)**
  - **Umfang:**
    - Regeln pro Werkzeug und Befehlsmuster: erlauben, nachfragen, verbieten.
    - Nachfragen als Dialog im Browser.
    - Einstellungsseite.
    - Presets (Read-only, Chat-only, MCP-Read-only) per Startoptionen bzw. Bridge.
  - **Abnahme:** `rm -rf` wird je nach Regel abgefragt oder blockiert.
  - **Stand (Teil 1, Regeln):** neues Modul `modules/permissions/` (Regeln, Datei, Route, Prüfung), `packages/bridge/src/permissions.ts`, Settings › Freigaben (`packages/web/components/PermissionsConfig.tsx`) (PLAN §8 E34).
    - Regeln in `<state>/tool-permissions.json`: Werkzeug (mit `*`), für `bash` und pi's Dateiwerkzeuge ein Befehls- oder Pfadmuster, Aktion erlauben/nachfragen/verbieten; Verbieten vor Nachfragen vor Erlauben; Standard für Aufrufe ohne Regel: erlauben oder nachfragen. Ab Werk an, mit Nachfragen für rekursives `rm`, `sudo`, `git push --force`, `git reset --hard`, `git clean -f`.
    - Die Bridge prüft jeden Aufruf beim Server (`tool_call`, auch Codemode-Aufrufe); „nachfragen“ ist pi's `select`-Dialog (Erlauben, In dieser Session erlauben, Verbieten), im Browser wie jeder Extension-Dialog. Ohne Antwort des Servers wird blockiert.
    - Nebenbei: pi schließt einen Dialog mit Abort-Signal bei Stop, ohne es RPC zu sagen; `ProcessManager.dismissUi` schließt ihn auf allen Seiten (`extension_ui_closed`). Die Abschnitts-Icons der Einstellungen stehen in einer eigenen Datei (Zeilenbudget).
    - **Abweichungen, offen zur Bestätigung:** (1) Die Regeln gelten global für alle Projekte, nicht je Projekt. (2) Pfadregeln gelten nur für pi's Dateiwerkzeuge; was `bash` liest oder schreibt, sehen nur Befehlsregeln (Grenzen erst mit der Sandbox, T8.1). (3) „In dieser Session erlauben“ gilt, bis der Server neu startet, und nur für genau diesen Befehl oder Pfad. (4) T7.4 kommt in zwei Commits (Regeln, dann Presets).
    - Abnahme: `src/permissions.integration.test.ts` (echtes pi: `rm -rf` nachgefragt, Verbieten/Erlauben, Verbots-Regel ohne Dialog, In dieser Session erlauben, Stop), `src/permissions.e2e.test.ts` (echte UI: Dialog, Regel in den Einstellungen).
  - **Ergebnis (Teil 2, Presets):** `packages/bridge/src/tools.ts`, `packages/bridge/src/tool-selection.ts`, `modules/chat/src/tools.ts`, Chat-only-Start in `packages/server/src/session-relation.ts` (PLAN §8 E35).
    - Read-only, Default, Full und Chat only des Composers heften die eingebauten Werkzeuge an, als `pi-web:tool-selection`-Eintrag in der Session (Pi Webs Format, also mit Pi-Web-Sessions verträglich). Die Bridge setzt den Pin bei jedem Start und nach `navigate_tree` über die eingebauten Werkzeuge; Extension-, MCP- und Code-mode-Werkzeuge bleiben. `get_tools`/`set_tools` gehen über die Bridge; ohne Pin gilt pi's `defaultTools`.
    - Chat only startet pi ohne Werkzeuge, Extensions (außer der Bridge), Skills, Vorlagen, Themes und MCP; jeder Lauf bekommt nur die Kontextdateien als System-Prompt. Ein Wechsel hinein oder heraus startet pi auf derselben Datei neu, die Seite verbindet sich wieder (`recreated`). Kopien und Side-Chats einer Chat-only-Session sind Chat only.
    - Ein Read-only-Pin oder ein Subagent mit nur lesenden Profil-Werkzeugen blockiert MCP-Werkzeuge ohne `readOnlyHint` (Pi Webs Read-only-MCP-Regel, jetzt in der Bridge vor der Freigabe-Prüfung).
    - `GET /api/sessions/:id` nennt den Pin (`toolNames`), `/api/agent/new` nimmt ihn an.
    - **Abweichungen, offen zur Bestätigung:** (5) In Chat only gibt es kein Modell, das nur eine Extension anbietet (pi startet ohne Extensions); pi's eigene Fehlermeldung erreicht den Benutzer, Pi Webs eigene Meldung (#804) entfällt. (6) Die PowerShell-Fälle der Presets entfallen (nur Linux/macOS). (7) `PI_CODEMODE_MAX_WORKERS` bekommt keinen eigenen Pi2Web-Standard mehr; es gilt pi's.
    - Abnahme: `packages/bridge/src/tools.test.ts`, `src/tool-presets.integration.test.ts` (echtes pi: Read-only bei neuer Session, nach Neustart und Aufheben; Chat only ohne Werkzeuge mit `AGENTS.md` als Prompt und zurück; frische Session vor der ersten Nachricht; Side-Chats von Read-only- und Chat-only-Eltern; Pin nach `navigate_tree`), `src/tool-presets.e2e.test.ts` (echte UI: Read-only, dann Chat only).

## Phase 8: Sandbox (Unterscheidungsmerkmal)

- [x] **T8.1 Session-Sandbox**
  - **Umfang:**
    - Optional pro Projekt oder Session.
    - Linux: bubblewrap. Projektordner schreibbar, Agent-Verzeichnis nach Bedarf, Rest nur lesbar oder unsichtbar, Netzwerk an/aus.
    - macOS: ein `sandbox-exec`-Profil.
    - UI-Schalter mit Status.
    - **Für Phase 12:** Den Sandbox-Start als Paket unter `packages/`, damit der Remote-Runner ihn nutzt; dort ist er ab Werk an (PLAN.md §7.3).
  - **Abnahme:** In der Sandbox scheitert ein Lesezugriff auf `~/.ssh`; ohne Sandbox gelingt er.
  - **Entscheidung des Nutzers (2026-12-04):** Nur die Werkzeuge kommen in die Sandbox, nicht der ganze pi-Prozess. pi bleibt mit seinen Zugangsdaten und der Verbindung zum Modell draußen, wie pi's Gondolin-Beispiel (`docs/containerization.md`). Damit kann der Agent `auth.json` und die Provider-Schlüssel nicht lesen, und „Netzwerk aus“ braucht keinen Proxy.
  - **Ergebnis Teil 1 (Sandbox, Bridge, API; die UI folgt in Teil 2):** PLAN §8 E36.
    - `packages/sandbox` (ohne Abhängigkeiten, für die Bridge in pi und später den Runner): Regel (`sandboxPolicy`), bubblewrap-Argumente, macOS-Profil (`sandbox-exec`), Umgebung, Start-Probe, Pfad-Prüfung für pi's Datei-Werkzeuge, der Session-Eintrag `pi2web:sandbox`.
    - Regel: System nur lesbar, Projektordner schreibbar; unsichtbar (leer) sind `/home`, `/root`, die eigene Home, pi's Agent-Ordner, pi's Session-Ordner, `/tmp`, `/var/tmp`, der Temp-Ordner des Hosts und `/run` (Docker-, D-Bus-, Agent-Sockets; mit Netz bleibt der Resolver lesbar). Neue Namensräume für alles, Netz nur, wenn erlaubt; eigenes `/proc` und `/dev`, `--new-session`, `--die-with-parent`. Die Befehle bekommen eine kurze Umgebung ohne Schlüssel und Tokens (`PATH`, `HOME`, Sprache, Terminal, `PI_SESSION_ID` u. a.; Proxy- und CA-Variablen nur mit Netz). Abgelehnt wird ein Ordner, der die Home oder pi's Ordner enthält oder in pi's Ordner liegt.
    - Bridge (`packages/bridge/src/sandbox.ts`): liest die Wahl bei jedem Start; `bash` wird durch pi's eigene Definition mit einem Spawn-Hook ersetzt (Ausgabe, Zeitlimit und Abbruch bleiben pi's), `!`-Befehle über `user_bash` mit pi's lokalem Backend; read/write/edit/ls/grep/find werden im `tool_call` gegen dieselbe Regel geprüft (Schreiben nur im Projekt, nichts Verborgenes lesen, keine Suche von oberhalb eines verborgenen Ordners, Links aufgelöst). Das Ersetzen von `bash` ändert die aktiven Werkzeuge nicht (ein Read-only-Pin bekommt kein `bash`).
    - Fail closed: Eingeschaltet wird erst, wenn eine Probe in genau dieser Sandbox läuft; sonst 409 und nichts gespeichert. Ist eine Session als sandboxed gespeichert und die Sandbox startet nicht (bwrap fehlt, User-Namespaces aus), sind `bash`, `!` und die Datei-Werkzeuge gesperrt, bis sie ausgeschaltet wird.
    - API: `POST /api/agent/:id` `{ type: "get_sandbox" }` und `{ type: "set_sandbox", enabled, network }` → `{ enabled, network, state: off|on|unavailable, reason? }`; `/api/agent/new` nimmt `sandbox: { enabled, network }` und startet die Session nicht, wenn die Sandbox nicht startet. Änderung während eines Laufs: 409.
    - Subagents eines sandboxed Elternteils bekommen dessen Wahl in ihre Datei; ein Subagent von außerhalb wird darin nicht fortgesetzt. Side-Chats und Forks kopieren den Eintrag mit.
    - **Abweichungen, offen zur Bestätigung:** (1) Werkzeuge anderer Extensions und von pi gestartete MCP-Server laufen außerhalb der Sandbox (Folge der Entscheidung oben). (2) Nur pro Session, noch nicht pro Projekt (mit Teil 2b erledigt: Vorgabe pro Projekt). (3) Außerhalb der Home bleibt das System lesbar (`/etc`, `/opt`, `/srv`, `/mnt`); Werkzeuge in der Home (`~/.local/bin`, nvm, cargo) fehlen in der Sandbox. (4) macOS: Profil erzeugt und per Unit-Test geprüft, auf einem Mac noch nicht gelaufen.
    - Abnahme: `src/sandbox.integration.test.ts` gegen echtes pi und bubblewrap (Modell-`bash`, `!`-Befehl und `read` erreichen `~/.ssh` und pi's Ordner nicht, Projekt beschreibbar, kein Netz, Wahl übersteht einen Neustart, ohne Sandbox gelingt dasselbe `cat`; ein Home-Ordner wird abgelehnt), `packages/sandbox/src/sandbox.test.ts` (mit echtem bwrap), `packages/bridge/src/sandbox.test.ts`.
  - **Anforderung des Nutzers (2026-12-04):** Die Sandbox muss abschaltbar sein, und der Nutzer gibt an, welche Ordner außer dem Projekt gesehen oder geschrieben werden dürfen (Freigabeliste), weil manche Befehle Dateien außerhalb brauchen.
  - **Ergebnis Teil 2a (freigegebene Ordner, Backend):** PLAN §8 E37.
    - Abschalten: pro Session über `set_sandbox { enabled: false }` (seit Teil 1); der Schalter in der UI kommt in Teil 2b.
    - Freigabeliste in Pi2Web's Zustandsordner (neues Modul `modules/sandbox`; mit Teil 2b umbenannt in `sandbox.json` und `GET/PUT /api/sandbox/settings`), Einträge `{ path, access: read|write, project? }`, höchstens 100; ohne `project` für alle Projekte, sonst für Sessions in diesem Projekt und darunter. Abgelehnt: relative oder nicht normalisierte Pfade, Steuerzeichen, `/`. Fehlt die Datei oder ist sie unlesbar, ist nichts freigegeben (fail closed, `unreadable` in der Antwort).
    - Die Bridge holt die Liste für ihr Projekt bei jedem Aufbau der Sandbox vom Server (`sandbox.folders`, der Server nimmt den Ordner des Prozesses, nicht den der Bridge). Ohne Antwort startet die Sandbox nicht (`unavailable`). Ein `PUT` baut jede laufende Sandbox neu auf (`sandbox.refresh`), wirksam ab dem nächsten Befehl.
    - Regel: freigegebene Ordner werden nach den verborgenen eingebunden (bwrap `--ro-bind`/`--bind`, macOS Allow-Regeln), kürzeste zuerst, sodass ein innerer Ordner in sich entscheidet. Geschützt bleiben auch in einem freigegebenen Ordner: pi's Agent-Ordner, pi's Session-Ordner, Pi2Web's Zustandsordner (`P2W_STATE_DIR`) und der Ordner des Bridge-Sockets. Ein Projekt, das einen davon enthält, wird abgelehnt. pi's Datei-Werkzeuge folgen derselben Regel.
    - Nebenbei behoben: (a) Eine als sandboxed gespeicherte Session stand nach einem Neustart von pi auf `unavailable` (die vorbereitete Sandbox wurde nicht übernommen), Befehle wurden also abgelehnt statt in der Sandbox ausgeführt. (b) Pi2Web's Zustandsordner war lesbar, wenn `P2W_STATE_DIR` außerhalb der Home lag; jetzt ist er immer verborgen.
    - **Abweichungen, offen zur Bestätigung:** (8) Eine Schreib-Freigabe für die Home oder einen Ordner mit Startdateien (`~/.bashrc`, `~/.config`) lässt Befehle Dateien ändern, die später außerhalb der Sandbox laufen; eine Freigabe von `/run` oder einem Ordner mit Docker-Socket öffnet den Weg hinaus. Das bleibt die Entscheidung des Nutzers; die UI (Teil 2b) warnt davor. (9) Die Liste gilt global mit optionalem Projekt, nicht pro Session.
    - Abnahme: `src/sandbox.integration.test.ts` (zusätzlich: nach einem Neustart läuft der Befehl in der Sandbox; ein in der Home freigegebener Ordner ist in der laufenden Session schreibbar und nach dem Entfernen wieder verborgen), `packages/sandbox/src/sandbox.test.ts` (Lesen, Schreiben, innerer Ordner gewinnt, geschützter Ordner in freigegebener Home, mit echtem bwrap; macOS-Profil), `packages/bridge/src/sandbox.test.ts` (Liste vom Server, Neuaufbau, keine oder unbrauchbare Antwort), `modules/sandbox/src/sandbox.test.ts`.
  - **Ergebnis Teil 2b (UI):** PLAN §8 E37.
    - Composer: Schalter „Sandbox“ neben dem Werkzeug-Preset mit Aus / An (ohne Netz) / An, mit Netz; das Symbol zeigt den Zustand, „nicht verfügbar“ mit dem Grund der Bridge. Während eines Laufs gesperrt, für Subagents und Builder-Sessions ausgeblendet (wie die Presets). „Für neue Sessions in diesem Projekt verwenden“ speichert die Wahl als Projekt-Vorgabe. Eine geöffnete Session zeigt die Wahl aus ihrer Datei (`sandbox` im Session-Detail, ohne pi zu starten) und, sobald pi läuft, den Zustand der Bridge (`get_sandbox`).
    - Neue Session: startet mit der Vorgabe ihres Projekts (des innersten, das sie enthält) und schickt sie mit `/api/agent/new`.
    - Einstellungen › Sandbox: Projekte mit Sandbox- und Netz-Schalter, „Dieses Projekt hinzufügen“; freigegebene Ordner mit Zugriff (Lesen / Lesen und schreiben) und Projekt (leer = alle); Hinweis, wenn bwrap fehlt oder die Datei unlesbar ist. Warnungen bei heiklen Freigaben: Home (oder darüber) lesbar, Home oder Startdateien (`~/.config`, `~/.local`) schreibbar, Dienst-Sockets (`/run`, Docker), Systemordner schreibbar.
    - Server: Datei `sandbox.json` mit `folders` und `projects`; `GET /api/sandbox/settings` nennt zusätzlich `home` und `available` (ob bwrap bzw. `sandbox-exec` vorhanden ist).
    - **Abweichungen, offen zur Bestätigung:** (10) Ordner werden eingetippt, nicht ausgewählt. (11) Die Projekt-Vorgabe wendet der Browser an, nicht der Server: ein anderer Client, der `/api/agent/new` ohne `sandbox` ruft, startet ohne Sandbox.
    - Abnahme: `src/sandbox.e2e.test.ts` (echte UI, echtes pi und bwrap: Projekt in den Einstellungen eingeschaltet, neue Session startet sandboxed, `~/.ssh` unerreichbar, im Composer ausgeschaltet, dann lesbar), `packages/web/lib/sandbox.test.mjs`, `modules/sandbox/src/sandbox.test.ts`.

- [x] **T8.2 ⛳ Zwischenstand**
  - **Prüfen:** Funktionsvergleich mit Pi Web anhand der Tabelle in PLAN.md §6 und einem Durchlauf aller E2E-Tests.
  - ⛳ Dem Nutzer berichten.
  - **Ergebnis (2026-12-04, Stand `main` nach T8.1):**
    - Durchlauf: `npm run check` grün mit gebautem Web-Paket, also mit allen E2E-Tests: 842 Server-, Modul-, Integrations- und E2E-Tests (1 übersprungen: „unlesbare Datei“ ist als root nicht prüfbar), 1919 Browser-Tests aus Pi Web. 16 E2E-Dateien mit 29 Tests gegen echte UI, echtes pi und Mock-Modell. Ohne `npm run build` überspringt `npm test` die E2E-Tests still; das soll T11.3 (CI) abfangen.
    - PLAN §6, Zeile für Zeile: umgesetzt sind Chat bis Tool-Presets (T3.1–T6.6), Fork/Baum/Edit-from-here (T4.3, T7.2), Subagents und Side-Chats (T7.3) sowie neu Werkzeug-Freigabe und Session-Sandbox (T7.4, T8.1) und Token-Login (T1.3). Terminal entfällt (Entscheidung 2026-12-01).
    - Noch offen laut Plan: Workflows (Phase 9), Push/PWA-Ton/Debug-Panel und Sprachen (Phase 10), Remote-Runner (Phase 12), Sicherheits-Review, Paketierung und Umstellung (Phase 11). Die Orchestrator-Bedienung hat noch keine Tasks.
    - Pi Webs Server-Tests, die noch nicht übernommen sind, gehören zu T9 (Workflows), T10.1 und T11.2 (`docs/tests-takeover.md`).
    - Offen zur Bestätigung sind die Abweichungen in T3.2, T4.3, T4.4, T5.2, T6.1–T6.6, T7.2, T7.3, T7.4 und T8.1 (je bei der Task).
    - **Bestätigt vom Nutzer (2026-12-04).** Abweichungen werden weiterhin bei jeder Task notiert und am Ende gesammelt durchgegangen. Seit 2026-12-04 gesammelt in [ABWEICHUNGEN.md](ABWEICHUNGEN.md).

## Phase 9: Workflows

- [x] **T9.1 Engine und reine Logik übernehmen**
  - **Kopieren:** `lib/workflows/` (Engine, Expressions, Nodes, DB-Migrationen, Credentials, HTTP-Helfer) samt Tests.
  - **Ersetzen:** pi-Abhängigkeiten (`agent/session.ts`, `service.ts`, `paths.ts`, `nodes/pi-triggers.ts`, `editor-helpers.ts`, `plugins/discover.ts`) durch Schnittstellen.
  - **Abnahme:** Engine-Tests grün ohne pi.
  - **Ergebnis:** PLAN §8 E38. Paket `@pi2web/workflows` (`packages/workflows`), ohne pi, ohne Next, ohne HTTP-Framework.
    - `lib/workflows/` liegt unter `packages/workflows/src/` an denselben Pfaden; Imports mit `.ts`/`node:`, statische Imports statt `jiti`, keine Parameter-Properties, `noUncheckedIndexedAccess` ohne `!`.
    - Schnittstellen: `host.ts` (`WorkflowHost`: erlaubte Ordner, Vertrauen, Agent-Profile, Subagent-Schalter, Push, Sessions löschen, Plugin-Suche, Session-Aktionen, CLI-Session-Ordner; jedes Teil optional, fehlt es, gilt das Sichere), `agent/session.ts` (`AgentSessionDriver`; ohne Treiber `agent_unavailable`). `createWorkflowService({ agentDir, host })`, der Datenordner kommt vom Server; der globale Service (`getWorkflowService`) entfällt. `service.ts` gibt Prüfungen und Wiederanlauf an `service-checks.ts` und `service-recovery.ts` ab.
    - Ersetzt: `paths.ts` ohne pi-Ordner; `nodes/pi-triggers.ts` liest CLI-Sessions über den Host; der Pi-Session-Node (`nodes/pi-session.ts`) über `host.sessions`; `plugins/discover.ts` über `host.discoverPlugins`. Git-Node (`nodes/git.ts`) und Git-Trigger laufen über das gehärtete `runGit` aus `@pi2web/git` (S5); `runGit` nimmt dafür zusätzliche Umgebung an. `typebox` → Zod, `proper-lockfile` → `triggers/lock.ts`, Pi Webs `atomic-file`, `turn-written-files` und Befehlsumgebung als eigene kleine Dateien.
    - Framework-frei: Webhook, Formular, Chat und neu `handleResumeWebhook` (vorher eine Next-Route) als `Request → Response`. Das Workflow-CLI (`bin/pi-web-workflows.js`) wurde zu `offline.ts` (`offlineBackup`, `rotateCredentialKey`); die Kommandozeile dazu kommt mit T9.2.
    - Tests: 17 Dateien, 126 Tests (`docs/tests-takeover.md`), grün ohne pi. Hermetisch (B1–B3): `test-support/hermetic-env.mjs` leert `P2W_*`/`PI_WEB_*` vor jedem Test; geprüft mit absichtlich falschen Werten für alle Variablen, die das Paket liest. Das Beispiel-Plugin liegt als Fixture beim Loader-Test.
    - Nebenbei behoben: Zwei Versionen in derselben Millisekunde kamen in zufälliger Reihenfolge (`ORDER BY created_at DESC, rowid DESC`; Fehler aus Pi Web, zeigte sich unter Last). Drei Scanner-Tests in `packages/session-files` brauchten pi, hatten aber kein `skipWithoutPi`.
    - Zeilenbudget: Die 14 übernommenen Engine-Dateien über 400 Zeilen (z. B. `engine/runner.ts` 1078, `triggers/manager.ts` 762) stehen wie die UI in `tools/loc-baseline.json` und dürfen nur schrumpfen; `nodes/actions.ts` (453) ist aufgeteilt (`git.ts`, `pi-session.ts`, `action-helpers.ts`).
    - Abhängigkeiten in `pi2web/docs/dependencies.md`: `acorn`, `croner`, `fast-xml-parser`, `fflate`, `jmespath`, `luxon`, `marked`, `node-html-parser`, `turndown` (alle aus Pi Web, gleiche Versionen).
    - **Abweichungen, offen zur Bestätigung:** (1) Der Git-Node führt bei `commit`/`checkout` keine Git-Hooks und keine Filter des Repos mehr aus (Härtung S5). (2) Die „geschriebenen Dateien“ eines Agent-Laufs erkennen `write`, `edit` und MCP-Varianten, nicht mehr `apply_patch`. (3) Umgebungsvariablen heißen `P2W_*` statt `PI_WEB_*` (`PI_WEB_PASSWORD` → `P2W_PASSWORD`, `PI_WEB_HOSTNAME` → `P2W_HOST`, sonst gleiches Suffix). (4) Die Warnung „ungeschützt erreichbar“ richtet sich nach `P2W_AUTH=none` und `P2W_HOST` statt nach `PI_WEB_PASSWORD`. (5) Workflow-Datenordner wählt der Server (T9.2), nicht mehr pi's Agent-Ordner. (6) Schemafehler einer Workflow-Datei haben andere Texte (Zod statt typebox; Code `schema`, Pfad vorn, höchstens 20). (7) Verschoben: Builder (T9.3), Lesen des Ressourcen-Snapshots eines Agent-Laufs (T9.3), `client/` und die Editor-Tests (T9.6), Next-Handler und Proxy-Test (T9.2/T9.4), die Integrationstests mit pi (T9.3/T9.5), das Workflow-SDK-Paket (T9.5). (8) Formular- und Chat-Trigger zählen weiter nicht als unvertraute Auslöser (wie Pi Web); in T9.4 prüfen. (9) Zeilenbudget über die Baseline statt Aufteilen, wie bei der UI (T2.x, ebenfalls offen).
    - Beobachtet, nicht T9.1: `src/sessions.integration.test.ts` „warm list of many sessions“ (echtes pi) schlug einmal von drei vollen Läufen fehl (weniger als 500 Sessions in der ersten Liste); allein immer grün. Läuft erst, seit pi hier installiert ist; nachzugehen. **Behoben (2026-12-04):** Der Katalog wird pro State-Ordner geteilt und 30 s gecacht; der Test schrieb seine 500 Dateien an Pi2Web vorbei in denselben Ordner wie der Test davor, dessen Liste dann noch galt. Er bekommt jetzt eigene Ordner (die Seite selbst bemerkt fremde Dateien über `/api/agent/running`).

- [x] **T9.2 Workflow-API auf Hono**
  - **Umfang:** 46 Routen unter `/api/workflows`, je mit Zod-Schema; Health-Route ohne Login, nur mit Status.
  - **Abnahme:** API-Tests aus der Quelle grün.
  - **Ergebnis:** PLAN §8 E39. Modul `@pi2web/module-workflows` (`modules/workflows`), 41 der 46 Routen; die 4 Builder-Routen kommen mit T9.3, `versions/:versionId/restore` entfällt (siehe unten).
    - Aufteilung: `workflow-routes.ts` (Liste, Anlegen, Lesen, Speichern mit Versionsprüfung, Umbenennen, Löschen, Duplizieren, Aktivieren, Test-Webhook, Testlauf, Versionen, Export, Import, Vorlagen), `execution-routes.ts` (Ausführungen, Stop, Retry, Resume, Binärdaten, Event-Stream), `project-routes.ts` (Projektordner, Vertrauen, Evaluations), `editor-routes.ts` (Knotentypen, dynamische Optionen, Agent-Profile, Validierung, Ausdrucksvorschau), `credential-routes.ts`, `admin-routes.ts` (Einstellungen, `$vars`, Health, Backup, Prune, Audit, Plugins, Insights); Schemas in `schemas.ts`, Fehlerform `{ error, code, details? }` wie Pi Web in `http.ts`.
    - Host der Engine (`host.ts`): erlaubte Ordner = Datei-Scope von `/api/files`, Vertrauen = ausdrückliche Entscheidung in pi's `trust.json`, Agent-Profile und Subagent-Schalter vom Subagents-Modul, Skill-Liste vom Settings-Modul; beides reicht `src/modules.ts` herein (Module importieren einander nicht). Dafür neu: `TrustStore.decisionSync`, `readJsonObjectSync` (pi-config), `listProfilesSync`, `readSubagentSettingsSync`, `workflowAgentProfiles`.
    - Server: `P2wModule` bekommt `publicApiPaths` (exakte Pfade ohne Login; die Route sieht `c.get("authenticated")`), `start` (nach dem Listen: der Workflow-Dienst und seine Trigger starten mit dem Server) und `close` (beim Beenden vor den pi-Prozessen: Event-Streams zu, keine neuen Trigger, Läufe bekommen `P2W_WORKFLOW_SHUTDOWN_GRACE_MS`, Standard 30 s).
    - Kommandozeile aus T9.1 nachgereicht: `pi2web workflows backup <Ordner> [--no-binary]` und `pi2web workflows rotate-key [--new-key <key>]` (`src/workflow-cli.ts`).
    - Tests: `proxy.test.mjs` → `modules/workflows/src/auth.test.ts`; neu `routes.test.ts`, `src/workflow-cli.test.ts`, `packages/pi-config/src/trust.test.ts`, ein Fall für `listProfilesSync` (`docs/tests-takeover.md`). `npm run check` grün.
    - Nebenbei behoben: Ersatz-Port der Engine für Links ohne öffentliche URL war Pi Webs 30141 statt 31415; der Credential-Test gab bei Nicht-Error-Würfen `String(error)` zurück. Paket-Unterpfade heißen `@pi2web/workflows/<pfad>` ohne `.ts`.
    - **Abweichungen, offen zur Bestätigung:** (1) Workflow-Daten (`workflows.db`, `workflows/`, `workflow-data/`, `workflows.key`, Lock) liegen in Pi2Webs Zustandsordner (`P2W_STATE_DIR`, Standard `~/.pi/pi2web`) statt in pi's Agent-Ordner; Pi-Web-Daten lassen sich bei gestopptem Server dorthin kopieren. (2) `POST /api/workflows/:id/versions/:versionId/restore` entfällt (die UI stellt über `PUT … source: "restore"` wieder her). (3) Noch nicht im Host, bis dahin das Sichere: Push (T10.1), Pi-Session-Node und Löschen der Agent-Sessions beim Prunen (T9.3), CLI-Sessions für den Session-Trigger und die Plugin-Suche samt gebündelter `workflow-plugins` (T9.5); bis dahin sieht der Session-Trigger keine CLI-Sessions und es laden keine Workflow-Plugins. (4) Health erkennt die Anmeldung am Cookie oder an Basic-Zugangsdaten; der Header `x-pi-web-authenticated` des Proxys entfällt. (5) Vertrauen, Agent-Profile und Subagent-Schalter liest die Engine synchron und ohne Lock (sie prüft synchron); eine unlesbare Datei gilt als „nicht vertraut“ bzw. „keine Profile“. (6) Unbekannte Fehler antworten „Internal error“ (500) statt mit ihrer Meldung; ungültige Felder „Invalid field: x“ (400) statt eigener Texte; ein Body ohne JSON-Content-Type 415. Eigene Meldungen behalten nur Engine-Fehler und die bekannten Ablehnungen (Import, `$vars`, Profilspeichern, Backup). (7) Ordner, die der Client nennt, gelten nur im Datei-Scope: ein Projekt-Agentenprofil speichern (Pi Web prüfte nicht), Profile und Skills für einen Ordner (sonst Home), Projekt-`mcp.json` (sonst nur die globale). (8) `PI_WEB_DISABLE_WORKFLOWS`/`PI_WEB_WORKFLOWS=0` entfällt: der Dienst startet mit dem Server; die Kommandozeile hat kein `--agent-dir` mehr. (9) Der Event-Stream hält die Verbindung mit SSE-Kommentaren alle 15 s statt `{ type: "heartbeat" }` alle 30 s (der Client überging beides). (10) Ladefehler von Plugins (`registryErrors`) gehen wie in Pi Web an angemeldete Nutzer.

- [x] **T9.3 Agent-Node und „Build with pi“ über RPC**
  - **Umfang:**
    - Der `pi.agent`-Node startet einen RPC-Prozess (mit Bridge).
    - Die Workflow-Tools-Extension (`agent/workflow-tools-extension.ts`) und die Builder-Extension (`builder/extension.ts`) wandern in die Bridge bzw. werden per `--extension` geladen und sprechen über den Kanal.
  - **Abnahme:** Szenario A0.1 und die Builder-Tests.
  - **Ergebnis:** PLAN §8 E40.
    - Agent-Node: `modules/workflows/src/agent-driver.ts` ist der `AgentSessionDriver` der Engine. Eine Agent-Session ist eine eigene pi-Session des ProcessManagers (Prozesslimit, Sidebar, Chat-Seite). Der Server schreibt ihre Datei vor dem Start (`agent-files.ts`: Kopf, direkt danach `pi-web:workflow-run`, Name, ggf. Tool-Pin; `wx`, 0600). Jeder Start liest die Ressourcen aus der eigenen Datei (`session-relation.ts` → `workflowRunLaunch` in `packages/shared/src/workflow-session.ts`): `--tools`-Allow-List, MCP-Server als `mcp__<server>__*`, `--no-skills`/`--no-extensions`/`--no-mcp`, Subagent-Steuerwerkzeuge nur nach Node-Policy, Prompt-Dateien. Modellprüfung gegen `get_available_models` des Kontrollprozesses, `--model`/`--thinking` geprüft. `keepSessionAliveMs`, Stop, Worktrees und Nutzung wie in Pi Web.
    - Werkzeuge über die Bridge: neue Kanal-Methoden `workflow.tools`, `workflow.call`, `workflow.confirm`, `workflow.cancel` (`packages/bridge/src/workflow-tools.ts`, Server: `modules/workflows/src/tool-calls.ts`). Der Server definiert die Werkzeuge einer Session aus `proc.workflow` (nie aus dem Aufruf): Sub-Workflows eines Agent-Nodes (`runWorkflowTool`, Modus `integrated`, Zeitlimit des Nodes) oder die 13 Builder-Werkzeuge (`builder-tools.ts`).
    - Builder: Zustand je Dienst als Klasse `WorkflowBuilder` (`packages/workflows/src/builder/`: Entwurf, ein Vorschlag je Workflow, Annehmen/Ablehnen, Testlauf, `builder_sessions`), dazu JSON-Patch, Diff, Layout und der Skill. Die Builder-Session startet mit `builderLaunch()` (nur `read` und die Builder-Werkzeuge, ohne Extensions, Skills, MCP, Vorlagen, Themes) in `~/pi-cwd` bzw. im Projekt. Die 4 Routen in `builder-routes.ts` mit Zod. Gemeinsame Picker-Daten in `editor-options.ts`.
    - Tests: `src/workflow-agent.integration.test.ts` (A0.1/A0.2, unbekanntes Modell, `keepSessionAliveMs`, Stop) und `src/workflow-builder.integration.test.ts` (Sub-Workflow als Werkzeug, Builder schlägt vor, testet trocken, Annehmen mit Versionskonflikt, Entwurf, zweite Nachricht) gegen das echte pi; `builder/builder.test.mjs`, `tool-calls.test.ts`, `workflow-tools.test.ts`, `workflow-session.test.ts`, `session-relation.test.ts`.
    - **Abweichungen, offen zur Bestätigung:** (1) Builder-Werkzeuge und Sub-Workflow-Werkzeuge registriert die Bridge, Definitionen und Ausführung liegen im Server; die Builder-Session lädt keine anderen Extensions. (2) Die Rückfrage vor einem echten Testlauf stellt die Bridge über pi's `confirm`-Dialog; der Server führt nur mit einem Einmal-Token aus, das an den Prozess gebunden ist (24 h gültig, höchstens 4 offen); ohne UI gilt „Nein“. (3) Ressourcen-Snapshot eines Agent-Laufs: Codemode, `ext:`-Selektoren und Skills/Extensions nach Namen werden nicht unterstützt; die Werkzeugliste behält nur Built-ins (fail closed). (4) Die MCP-Serverauswahl wird über `mcp__<server>__*` in pi's Allow-List durchgesetzt; ist keiner der gewählten Server gültig, startet pi mit `--no-mcp`. Mit „alle Extension-Werkzeuge“ (`allExtensionTools`, keine Allow-List) lässt sie sich nicht durchsetzen. (5) Ein Side-Eintrag gewinnt über andere Beziehungs-Einträge: eine Side-Chat-Kopie einer Agent-Session bleibt ein Side-Chat. (6) Agent- und Builder-Sessions sind Sessions der Sidebar und zählen gegen das Prozesslimit (Pi Web: im Prozess über das SDK). (7) `models_list` des Builders ohne Preise (RPC liefert keine). (8) Werkzeugfehler: Engine-Meldungen als „Error: …“, alles andere „The tool failed.“ statt `String(error)`; `/pi2web-bridge` als Builder-Nachricht 400, eine von pi abgelehnte Nachricht 502. (9) Verschoben auf T9.5: Pi-Session-Node (`host.sessions`, bis dahin `sessions_unavailable`) und Löschen der Agent-Sessions beim Prunen (`host.deleteSessions`, bis dahin bleiben die Dateien), beide brauchen eine Übergabe aus dem Sessions-Modul. (10) Nicht gegen das echte pi übernommen: die Golden-Prompt-Wiedergabe A3b.1 (aufgezeichnete Modellantworten) und A3.1/A3.2 aus `agent-profiles.integration.test.mjs` außer „Sub-Workflow als Werkzeug“ (Subagents mit eigenen Modellen, Structured-Output-Korrektur, Fallback-Modell, persistente Session, Worktree, Budget, `forkTemplate`); deren Engine-Logik decken die übernommenen Unit-Tests von T9.1 ab.

- [x] **T9.4 Öffentlicher Listener (behebt W1, W2)**
  - **Umfang:**
    - `/webhook*`, `/form*`, `/chat*` und `*-waiting` auf eigenem Port, ohne Cookies der Admin-UI.
    - Agent-Nodes hinter öffentlichen Triggern standardmäßig Read-only/Chat-only, mit Warnung beim Hochstufen.
  - **Abnahme:** Test, dass die Admin-API über den öffentlichen Port nicht erreichbar ist.
  - **Ergebnis:** PLAN §8 E41.
    - W1: `packages/server/src/public-app.ts` ist der öffentliche Listener (Hono, eigener `serve` in `src/main.ts`, `P2W_PUBLIC_HOST`/`P2W_PUBLIC_PORT`, Standard 127.0.0.1:31416, `off`). Module hängen über `publicRoutes` ein; ohne Login, Admin-Routen und Cookie-Header, Standard-Header (CSP-Sandbox, nosniff, no-referrer, no-store), sonst 404. Die Workflow-Routen dafür in `modules/workflows/src/public-routes.ts`; auf dem Admin-Port gibt es sie nicht mehr. Links aus `P2W_PUBLIC_URL`, der Einstellung oder der Adresse des Listeners; OAuth2-Redirect und Fehler-Workflow-Link auf dem Admin-Origin.
    - W2: `packages/workflows/src/agent/public-input.ts` bestimmt aus dem Graphen, welche Agent-Nodes öffentliche Daten erreichen, und begrenzt ihren Plan auf read, grep, find, ls ohne Extensions, MCP, Codemode, Subagents und Workflow-Werkzeuge (`plan-hash.ts` für den neuen Profil-Hash). Node-Parameter „Tools with public data“ (Standard Read-only); „As configured (unsafe)“ löst die Editor-Warnung `untrusted_input_to_privileged_agent` aus.
    - Tests: `public-app.test.ts`, `public-routes.test.ts`, `public-input.test.mjs`, `config.test.ts`, in `src/main.test.ts` der echte Prozess mit beiden Ports (Abnahme: Admin-API, SPA und Login über den öffentlichen Port 404, auch mit Cookie, Token und Basic) und ein belegter Port, in `src/workflow-agent.integration.test.ts` ein Webhook vor einem Agenten mit vollen Werkzeugen gegen das echte pi (pi bekommt nur die lesenden).
    - Abweichungen: T9.4/1–9 in [ABWEICHUNGEN.md](ABWEICHUNGEN.md); T9.1/8 damit erledigt.

- [x] **T9.5 Trigger, Plugins, OAuth2**
  - **Umfang:**
    - Schedule, Session-Trigger, Chat- und Form-Trigger.
    - Plugin-Laden und Hot-Reload (W4: Plugins in eigenem Prozess oder ausdrücklich als vertrauenswürdig markiert).
    - Routen `workflows/oauth2/*`.
    - Konnektoren HTTP, E-Mail, GitHub, Telegram.
    - Aus T9.3: Pi-Session-Node (`host.sessions`) und Löschen der Agent-Sessions beim Prunen (`host.deleteSessions`), über eine Übergabe aus dem Sessions-Modul.
  - **Abnahme:** Plugin-Tests aus der Quelle grün.
  - **Ergebnis:** PLAN §8 E42. Die gebündelten Plugins und das SDK liegen in `pi2web/`; alle 9 Plugin- und SDK-Tests laufen aus dem Quellbaum grün. Dazu: Übergabe aus dem Sessions-Modul (`sessionOperations`) für Pi-Session-Node, Löschen und CLI-Sessions; Plugin-Suche aus Settings › Plugins; OAuth2-Routen `/workflows/oauth2/auth` und `/callback` mit verschlüsselt gespeichertem Token.
    - Schedule, Chat-, Form- und Webhook-Trigger laufen wie in T9.1 und T9.4 (Session-Trigger jetzt mit CLI-Sessions).
    - Tests: `workflow-plugins/*/test`, `packages/workflow-sdk/examples`, `oauth2-routes.test.ts`, `plugin-discovery.test.ts`, `session-actions.test.ts`, `session-markdown.test.ts`, `sessions/workflow-host.test.ts`. `npm run check` in `pi2web/` grün (pi2web: 899 bestanden, 0 fehlgeschlagen; Web: 1913 bestanden).
    - **Abweichungen, offen zur Bestätigung:** T9.5/1–11 in [ABWEICHUNGEN.md](ABWEICHUNGEN.md). Am wichtigsten: W4 (Paketplugins laufen im Serverprozess, nicht im eigenen; T9.5/3) und die echten pi-Integrationstests, die in diesem Container übersprungen werden (T9.5/10).

- [x] **T9.6 Workflow-UI anbinden und E2E**
  - **Umfang:** Editor, Executions, Insights, Evaluations, Vorlagen; `e2e/workflows/*` aus der Quelle laufen lassen.
  - **Abnahme:** Die E2E-Szenarien P1–P7 sind grün.
  - **Ergebnis:** PLAN §8 E43. Alle Szenarien P1–P7 grün gegen den echten Server (beide Listener), das echte pi 1.7.0 und das Mock-Modell, in 13 Themes auf Desktop und Telefon.
    - `e2e/workflows/*.mjs`: Pi Webs Skripte P1 (Editor), P2 (Trigger, Credentials, Webhook), P3a (Agent-Profile, Subagents, Live-Transkript), P3b (Build with pi), P4 (Code-Node, Dateien, Retry, Debug in editor, Wait), P6 (Vorlagen, gehostetes Formular und Chat, Evaluations, Insights, Deutsch); neu P7 (`plugins.mjs`: gebündelte Plugins in den Einstellungen und im Node Creator, OAuth2-Anmeldung im Browser). Gemeinsames in `support.mjs`; gestartet von `e2e/workflows.test.ts`, je Skript ein Test.
    - P5 (A5.1): die Resilienz-Szenarien 1–7 (kill -9, SIGTERM, wartende Ausführung, verpasste Cron-Läufe, zwei Prozesse, 1 000 Webhooks, Pruning) gegen `@pi2web/workflows` in echten Prozessen, `e2e/workflows-resilience.test.ts`.
    - Client-Tests übernommen: `packages/web/lib/workflows/client/editor.test.mjs`, `safari.test.mjs`.
    - Behoben (in Pi Web ebenso vorhanden): Einfügemarke im Code-Editor nach Tab und Vervollständigung; „Debug in editor“ aus dem Executions-Tab. OAuth2: die Callback-Seite meldet dem Credential-Dialog das Ergebnis (BroadcastChannel; `window.opener` ist durch COOP getrennt). Texte nennen `P2W_*` und `pi2web workflows`.
    - Nebenbei: der seit T9.1 beobachtete flaky Test „warm list of many sessions“ (eigener Commit; Ursache bei T9.1).
    - `npm run check` in `pi2web/` grün mit gebauter Web-App: Typecheck, Lint, LOC-Budget grün; `npm test` 1 039 Tests (1 031 bestanden, 8 übersprungen wie vor T9.6, 0 fehlgeschlagen); `npm run test:slow` 14/14 (P1–P4, P6, P7 im Browser, Resilienz 1–7; rund 6 min); Web-Tests 1 944/1 944.
    - **Abweichungen, offen zur Bestätigung:** T9.6/1–6 in [ABWEICHUNGEN.md](ABWEICHUNGEN.md); T9.5/10 damit erledigt.

## Phase 10: Benachrichtigungen und Rest

- [x] **T10.1 Push, PWA, Ton, Debug**
  - **Umfang:** `push/*` (Endpunkte begrenzt, S12; VAPID-Subject eigen), Benachrichtigungston, Debug-Panel mit Prozess- und Stream-Status aus dem Server.
  - **Abnahme:** Push-Benachrichtigung am Ende einer Session.
  - **Ergebnis:** PLAN §8 E44. Abnahme erfüllt: `src/push.integration.test.ts` abonniert einen Test-Browser, lässt das echte pi einen Lauf beenden und entschlüsselt den Push (deutscher Text, Session-Name als Titel, Link und Tag); ein abgebrochener Lauf sendet keinen.
    - Neues Modul `modules/notify`: `GET /api/push/config`, `POST /api/push/subscribe` (Zod, S12), Web Push mit `node:crypto` (RFC 8291/8292), `push.json` im Zustandsordner, Push am Ende eines Laufs (`agent_settled`) und für Workflows (`host.notify`: Notify-Node, Freigaben, Wiederherstellung).
    - `GET /api/agent/debug` liefert das Format des Debug-Panels (`buildDebugSnapshot`): Prozesse, Start-Historie, letzte Events und Befehle, Idle-Frist, offene Streams je Seite, Subagent-Läufe, Workflow-Dienst. Module melden ihren Teil über `ctx.debug`.
    - Behoben: Lauf-Ende-Events tragen `subagentsActive`, sodass Ton und Benachrichtigung auf laufende Subagents warten.
    - PWA und Ton unverändert aus T1.6/T2.1; der Service Worker liest das gesendete Format.
    - Tests: `modules/notify/src/*.test.ts`, `packages/server/src/debug.test.ts`, `src/push.integration.test.ts`, `src/debug.e2e.test.ts` (Panel im echten Browser), Ergänzungen in `routes.test.ts` (Chat) und `subagents.integration.test.ts`. `npm run check` in `pi2web/` grün mit gebauter Web-App: Typecheck, Lint, LOC-Budget; `npm test` 1 063 Tests (1 055 bestanden, 8 übersprungen, 0 fehlgeschlagen); `npm run test:slow` 14/14; Web-Tests 1 944/1 944. Die Wurzel ist unverändert (nur `docs/rewrite`).
    - **Abweichungen, offen zur Bestätigung:** T10.1/1–12 in [ABWEICHUNGEN.md](ABWEICHUNGEN.md); T9.2/3 damit ganz erledigt. Am wichtigsten: S12-Grenzen (T10.1/3) und kein Push mehr für Workflow- und Builder-Sessions (T10.1/6).

- [x] **T10.2 Sprachen**
  - **Umfang:** en, de, zh-CN, zh-TW vollständig; fehlende Schlüssel per Test erkennen.
  - **Abnahme:** Der Schlüssel-Test ist grün.
  - **Ergebnis:** Abnahme erfüllt: `packages/web/lib/i18n/keys.test.mjs` grün, neben `registry.test.mjs` (jede Sprache hat Englischs Schlüssel und Platzhalter, Workflow-Texte eingeschlossen).
    - Der neue Test prüft die Gegenrichtung: Jeder Schlüssel, den der Client-Code als Literal nennt, steht in Englisch und damit in jeder Sprache; jeder aus einer Vorlage gebaute Schlüssel (`` `mcp.reason.${…}` ``) hat Texte unter seinem Präfix; kein Text nennt „Pi Web“, `pi-web` oder `PI_WEB_*`; kein Text ist leer. Beim Einführen fehlte kein Schlüssel.
    - Alle vier Sprachen nennen Pi2Web statt Pi Web (je rund 105 Texte; damit ist der offene Punkt aus T2.2 erledigt); drei Texte, die Pi Webs Variable `PI_WEB_DISABLE_MCP` oder seine Auslieferung mit pi nannten, sind neu formuliert. Die Hinweistexte des Servers an das Modell (Subagent-Bericht) nennen ebenfalls Pi2Web.
    - Tests: Web-Tests 1 948/1 948 (Erwartungen der MCP-, Vertrauens- und Datei-Tests auf den neuen Namen), `npm test`, Typecheck, Lint und LOC-Budget in `pi2web/` grün.
    - **Abweichungen, offen zur Bestätigung:** T10.2/1–4 in [ABWEICHUNGEN.md](ABWEICHUNGEN.md).

## Phase 12: Remote-Runner (vor Phase 11)

Entwurf und Entscheidungen: PLAN.md §7. Kommt ins erste Release, deshalb **vor Phase 11**. Setzt Phase 3–5, T7.4 und T8.1 voraus.

- [x] **T12.0 ⛳ Vorarbeit**
  - **Umfang:**
    - Quellen von pi-tower und bkiu/pi-config lesen (PLAN.md §7.2): Protokoll, Wiederverbinden, Dialog-Spiegelung.
    - Prüfen, ob Node 22 ohne zusätzliche Abhängigkeit einen WebSocket-Server über TLS 1.3 mit mTLS trägt; sonst eine Abhängigkeit vorschlagen.
    - Bedrohungsmodell Remote entwerfen (`pi2web/docs/threat-model-remote.md`).
  - ⛳ Dem Nutzer berichten.
  - **Ergebnis:** PLAN §7.12, §7.11 (offene Fragen F1–F3), §8 E45 (Vorschlag).
    - pi-tower 0.3.0 (npm-Paket) und bkiu/pi-config `remote-control.ts` gelesen; was wir übernehmen und was nicht, steht in PLAN §7.12.
    - Node 22.23 trägt TLS 1.3 mit mTLS über `node:tls` ohne Abhängigkeit (Prototyp mit zehn Fällen: fehlendes, fremdes, abgelaufenes Zertifikat, TLS 1.2, vertauschte Rollen per EKU, angehefteter Server-Schlüssel). Einen WebSocket-Server hat Node nicht, und sein WebSocket-Client kann kein Client-Zertifikat vorlegen. Vorschlag: reines TLS mit eigener Rahmung statt `ws` (F1). Zertifikate mit einem eigenen DER-Schreiber (im Prototyp von OpenSSL angenommen).
    - Bedrohungsmodell: `pi2web/docs/threat-model-remote.md` (A1–A6, R1–R22, Prüfliste für T11.1). Wichtigster Befund: Wartungsbefehle des Orchestrators (`pi install`, selbst ausgeführte Skripte) umgehen Sandbox und Freigaben (R13, F2).
    - Kein Code in `pi2web/` außer der Doku; die Checks sind davon nicht berührt.
    - **Abweichungen, offen zur Bestätigung:** T12.0/1–7 in [ABWEICHUNGEN.md](ABWEICHUNGEN.md).

- [x] **T12.1 Protokoll**
  - **Umfang:** `packages/remote-protocol`: Kontroll- und Datenkanal als Zod-Schemas, Protokollversion, Sequenznummern und Bestätigungen, Größenlimits.
  - **Abnahme:** Tests für jede Nachricht; eine fremde Protokollversion wird mit klarer Meldung abgelehnt.
  - **Ergebnis:** Abnahme erfüllt. Begonnen, während F1–F3 offen sind (Vorgabe des Nutzers 2026-12-04: Fragen später); das Paket hängt von keiner der drei Antworten ab, nur die Rahmung folgt dem Vorschlag zu F1.
    - Neues Paket `packages/remote-protocol` (nur `zod`): Handshake (`hello` beider Seiten, `welcome`, `refuse`), Kontrollkanal (Anfragen mit Methoden-Tabelle, Antworten, Status), Session-Kanal (pi-Datensätze unverändert, `dropped`, `exit`, `resync`), Transferkanal (Stücke, Ende mit SHA-256), `ping`/`pong`/`ack`/`bye`; Protokollversion 1.0 mit Aushandlung der Nebenversion; Längen-Rahmung mit Grenze vor dem Puffern; `Outbox`/`Inbox` für Sequenznummern, kumulative Bestätigungen, Wiederholung nach dem Wiederverbinden und `resync`.
    - Beschreibung: `pi2web/docs/remote-protocol.md`; `threat-model-remote.md` §5.1 an den Handshake angepasst.
    - Tests: `packages/remote-protocol/src/*.test.ts` (52): je Kanal und Richtung ein Beispiel für jede Nachricht (der Test prüft, dass keine fehlt) und Ablehnung bei fremdem Feld, fehlendem Feld, fremdem Typ; Methoden-Parameter und -Ergebnisse; Rahmung byteweise; Sequenzen mit Wiederverbinden; Handshake über einen echten Socket, bei dem eine fremde Version auf beiden Seiten mit „Protocol 2.0 of the orchestrator does not match 1.0 of this runner: update the runner.“ endet.
    - `npm test` in `pi2web/` 1 099 Tests (975 bestanden, 124 übersprungen, 0 fehlgeschlagen): In dieser Session ist pi nicht installiert, die 118 pi-Integrationstests liefen deshalb nicht (sie berührt diese Task nicht). Typecheck, Lint und LOC-Budget grün. Web-Tests und `test:slow` nicht gelaufen: kein Code außerhalb des neuen Pakets geändert, die Wurzel ist unverändert (nur `docs/rewrite`).
    - **Abweichungen, offen zur Bestätigung:** T12.1/1–7 in [ABWEICHUNGEN.md](ABWEICHUNGEN.md).

- [x] **T12.2 Kopplung und Sicherheit**
  - **Umfang:**
    - Orchestrator-CA, Server-Zertifikat, Settings-Schalter „Orchestrator-Modus“ (aus).
    - Einladung (Einmal-Code, ≤ 10 min, Fingerprint, Text und QR), Kopplung mit Prüfcode, Gerätezertifikat, mTLS.
    - Genau ein Orchestrator pro Remote-PC; keine LAN-Suche.
    - Widerruf, Zertifikatsrotation, Audit auf beiden Seiten.
    - Remote-Listener getrennt vom Admin-UI und vom öffentlichen Listener, nur an LAN- oder WireGuard-Adressen.
  - **Abnahme:** Ein nicht eingeladener, abgelaufener oder gesperrter Runner kommt nicht über den TLS-Handshake hinaus (Tests).
  - **Ergebnis:** Abnahme erfüllt. F1–F3 beantwortet (2026-12-04, PLAN §7.11).
    - Neues Paket `packages/remote-tls` (`zod`, `@pi2web/remote-protocol`): X.509-Zertifikate mit Ed25519 aus einem eigenen DER-Schreiber (CA nur für Geräte, Listener-Zertifikat mit EKU serverAuth, Gerätezertifikate mit EKU clientAuth, 30 Tage); Schlüssel und Zustand in `0600`-Dateien; Geräteliste als Sperrliste; Einladungen (128-Bit-Code nur als Hash, ≤ 10 min, einmalig, fünf falsche Codes machen offene Einladungen ungültig); Kopplungs-Listener nur bei offener Einladung; Haupt-Listener mit `rejectUnauthorized: true`, Geräteprüfung direkt nach dem Handshake, Widerruf schließt offene Verbindungen; Prüfcode (8 Ziffern) und Besitznachweis über den TLS-Exporter; Runner-Seite (`RunnerIdentity`, `pairRunner`): angehefteter Listener-Schlüssel, genau ein Orchestrator, Erneuerung, Pins, Entkoppeln; Audit-Log auf beiden Seiten.
    - Protokoll 1.1: Kopplungsnachrichten (`pair`, `pending`, `paired`, `refuse`) und die Kontrollmethoden `device.key`, `device.certificate`, `listener.pins`.
    - Neues Modul `modules/remote`: Schalter „Orchestrator-Modus“ (ab Werk aus; Schlüssel entstehen erst beim ersten Einschalten), Adresse nur LAN/WireGuard, Ports getrennt von Web-UI und öffentlichem Listener; Routen für Einladungen, Bestätigen/Ablehnen, Geräte, Widerruf, Audit; der Kontrollkanal antwortet auf `hello` und `ping` (Sessions und Transfers ab T12.3).
    - Beschreibung: `pi2web/docs/remote-protocol.md` (Kopplung, 1.1), `threat-model-remote.md` §5.2/§5.3 umgesetzt.
    - Tests: `packages/remote-tls/src/listener.test.ts` (Abnahme: ohne Zertifikat, fremde CA, selbst signiert mit dem Namen der CA, abgelaufen, TLS 1.2 und Listener-Zertifikat als Client-Zertifikat scheitern im Handshake; unbekanntes oder gesperrtes Gerät wird nach dem Handshake geschlossen, bevor ein Byte gelesen oder geschrieben ist; offene Verbindungen eines gesperrten Geräts schließen sofort; falscher Pin: der Runner sendet nichts), `pairing.test.ts` (Kopplung mit gleichem Prüfcode auf beiden Seiten, falscher Code, fünf Fehlversuche, einmalig, abgelehnt, abgelaufen, fremder Pin, fehlender oder fremder Besitznachweis, fremde Version, zweiter Orchestrator, Erneuerung, Schlüsselwechsel des Listeners), `units.test.ts`, `modules/remote/src/remote.test.ts` (Schalter aus, Adressen und Ports, Kopplung über die Routen, Kontrollkanal, Widerruf, Audit).
    - `npm test` in `pi2web/` 1 134 Tests (1 010 bestanden, 124 übersprungen, 0 fehlgeschlagen; übersprungen: pi fehlt im Container). Typecheck, Lint und LOC-Budget grün. Web-Tests und `test:slow` nicht gelaufen: kein Code der Web-App geändert; das neue Modul ist registriert und startet nur, wenn der Modus an ist (`src/modules.test.ts` lief mit).
    - **Abweichungen, offen zur Bestätigung:** T12.2/1–10 in [ABWEICHUNGEN.md](ABWEICHUNGEN.md).

- [x] **T12.3 Runner**
  - **Umfang:**
    - `packages/runner` mit Befehl `pi2web-runner` (pair, start, status, pause, unpair).
    - Sessions per Kontrollkanal starten und beenden, RPC-Frames durchreichen, nur in den beim Koppeln erlaubten Ordnern.
    - Sandbox und Werkzeug-Freigabe ab Werk an; volle Rechte nur nach Freischaltung pro Gerät.
    - Verbindungsabbruch nach PLAN.md §7.9: laufende Aufgabe zu Ende, Dialoge und Freigaben warten, neu verbinden, nachberichten.
    - Vorlagen für systemd und launchd.
  - **Abnahme:** Test: Verbindung mitten in einem Lauf trennen; der Lauf endet, nach dem Wiederverbinden hat der Orchestrator alle Events und das Ergebnis.
  - **Ergebnis:** Abnahme erfüllt.
    - Neues Paket `packages/runner`, Befehl `pi2web-runner`: `pair`, `start`, `status`, `pause`, `resume`, `unpair`, `folders`, `service systemd|launchd`.
      - Einstellungen in `settings.json` im Runner-Ordner: Ordner, Sandbox und Freigabe an, Wartung aus, höchstens 8 Läufe.
      - Lokale Steuerung über einen Unix-Socket.
      - Vorlagen für systemd (Nutzerdienst) und launchd.
    - Jede Session ist ein eigener `pi --mode rpc` mit Bridge.
      - Start nur in erlaubten Ordnern (reale Pfade), Fortsetzen per ID nur im selben Ordner.
      - Modell und Denkstufe beim Start wählbar.
      - pi-Befehle gehen nur nach einer Liste durch.
      - Sandbox-Zwang über die Bridge (`P2W_BRIDGE_SANDBOX=required`).
      - Werkzeug-Freigabe nach den eigenen Regeln des Runners; eine Nachfrage geht als pi-Dialog an den Orchestrator.
      - Audit ohne Befehlstexte.
    - Verbindungsabbruch nach PLAN §7.9: pi arbeitet weiter, Dialoge und Freigaben warten. Der Runner verbindet sich mit Backoff neu, die nummerierten Ströme schicken nach, was unbestätigt ist, und Anfragen mit derselben ID laufen nicht doppelt.
    - `packages/remote-tls`: `Link` (Schema, Ping, Bye) und `ReliableStream` (Outbox/Inbox an wechselnden Verbindungen).
    - `modules/remote`:
      - `DeviceControl`: Anfragen warten, solange das Gerät getrennt ist.
      - `RemoteSessionStream`: ein Strom pro Lauf.
      - Session-Kanäle.
      - Automatische Erneuerung des Gerätezertifikats nach zwei Dritteln der Laufzeit, gebunden an die Verbindung.
      - Widerruf vergisst Anfragen und Läufe.
    - Umzüge, damit der Runner nicht vom Server abhängt: `@pi2web/bridge/host`, `packages/permissions`, pi-Prüfung in `@pi2web/pi-rpc`.
    - Beschreibung:
      - `pi2web/docs/remote-protocol.md` (Abschnitt „The runner“, Lauf pro Strom);
      - `threat-model-remote.md` R17, R18, R20 umgesetzt;
      - README (Abschnitt „Remote runner“);
      - PLAN §8 E48.
    - Tests:
      - `modules/remote/src/runner.integration.test.ts` (Abnahme, echtes pi 1.7.0 mit Mock-Modell). Die Verbindung wird mitten im Lauf getrennt. Danach hat der Orchestrator alle Datensätze lückenlos und je einmal, dazu die Antwort und `agent_settled`. Eine nachgefragte Freigabe (`rm -rf build`) kommt während der Trennung an, wartet und läuft nach dem Wiederverbinden mit „Allow“.
      - `runner-control.integration.test.ts`:
        - nicht erlaubte Ordner, Befehlsfilter, Modellwahl, Fortsetzen per ID;
        - ohne startbare Sandbox laufen keine Werkzeuge;
        - pause, resume und unpair;
        - Zertifikatserneuerung.
      - `device-control.test.ts`.
      - `packages/runner/src/runner.test.ts`: Befehlsfilter, Ordner mit Link, Einstellungen, Umgebung, Dienstvorlagen, idempotente Anfragen, lokaler Socket.
      - Bridge: Sandbox-Zwang.
    - Ergebnisse:
      - `npm test` in `pi2web/` mit 1 168 Tests (1 131 bestanden, 37 übersprungen, 0 fehlgeschlagen), dreimal hintereinander;
      - `test:slow` grün (7 bestanden, 7 übersprungen);
      - Web-Tests grün (1 948);
      - Typecheck, Lint und LOC-Budget grün.
    - **Abweichungen, offen zur Bestätigung:** T12.3/1–11 in [ABWEICHUNGEN.md](ABWEICHUNGEN.md).

- [x] **T12.4 Remote im Orchestrator-UI**
  - **Umfang:** `modules/remote`; Remote-Sessions im Session-Adapter und in der Sidebar (gruppiert nach PC), Status „getrennt, läuft weiter“, Session-Liste und Transkripte, Dateibaum und Git des Remote-PCs, Benachrichtigungen, Settings › Remote (Geräte, Einladungen, Rechte, Ordner).
  - **Abnahme:** Eine Remote-Session lässt sich im UI wie eine lokale führen, inklusive Extension-Dialog.
  - **Ergebnis:** Abnahme erfüllt.
    - Remote-Sessions im Prozessmanager (`modules/remote/src/session-host.ts`): ein SessionProcess mit `RpcClient` über `RemoteTransport` (`@pi2web/pi-rpc`).
      - Neue Session in einem erlaubten Ordner des PCs (`session.start`), Fortsetzen per ID.
      - Übernahme eines Laufs, den der Runner nach einem Neustart des Orchestrators noch hat.
      - Befehls-IDs pro Client mit Präfix; die Antwort auf einen Dialog behält pi's ID.
      - Namensräume `remote.<Gerät>.<Session>` und `/@remote/<Gerät>/<Pfad>` (`@pi2web/shared/remote-ids`).
    - Protokoll 1.2: Lesemethoden `sessions.list`, `session.read`, `files.list`, `files.text`, `files.bytes`, `git.status`, `git.diff` und die Rechte im Status. Der Runner beantwortet sie in `packages/runner/src/workspace.ts`, nur in seinen erlaubten Ordnern.
    - Orchestrator:
      - `RemoteReads`: Session-Listen pro Gerät (3 s zwischengespeichert, nach Laufende neu), Transkripte in Stücken.
      - `workspace-routes.ts`: Dateibaum, Lesen, Download und Git des PCs, nur lesend, mit `nosniff` und CSP.
      - Session-Routen: Remote-Zeilen mit PC-Name und Online-Status, Umbenennen (setzt eine geschlossene Session auf dem PC fort), Sandbox-Anzeige nach den Rechten des PCs; was nicht geht, antwortet 409.
      - `GET /api/agent/running` meldet `remoteDisconnectedSessionIds`.
    - Web-App:
      - Settings › Remote (`RemoteConfig.tsx`): Modus und Adresse, Einladungen mit Prüfcode und fertigem `pair`-Befehl, PCs mit Versionen, Ordnern, Rechten, Sessions, letztem Kontakt, Zertifikat, Sperren.
      - Sidebar: Gruppenkopf mit dem PC-Namen, Markierung „getrennt, läuft weiter“.
      - Ordnerauswahl mit einem Knopf pro PC (`RemotePlaces.tsx`).
      - i18n in allen vier Sprachen.
      - Für das LOC-Budget ausgelagert: `SessionTreeBadges.tsx`, `group-drag-geometry.ts`, `sidebar-storage.ts`.
    - Benachrichtigungen über `agent_settled` wie bei lokalen Sessions.
    - Beschreibung:
      - `pi2web/docs/remote-protocol.md` (1.2, Abschnitt „The orchestrator's side“);
      - `threat-model-remote.md` §5.4, R9, neues R23;
      - `api-contract.md`;
      - README;
      - PLAN §8 E49.
    - Tests:
      - `src/remote.integration.test.ts` (Abnahme über die API, echtes pi auf dem Runner):
        - Antwort und Extension-Dialog;
        - Session-Liste, Transkript, Dateien und Git;
        - Ablehnungen (Sandbox, mkdir, Pfad außerhalb, Löschen);
        - Umbenennen einer geschlossenen Session und Fortsetzen;
        - Markierung „getrennt“.
      - `src/remote.e2e.test.ts` (Abnahme im Browser):
        - Composer im Ordner des PCs, gestreamte Antwort;
        - vier Dialoge der UI-Extension;
        - PC-Name in der Sidebar, getrennte Session markiert.
      - Unit-Tests: `transport.test.ts`, `remote-ids.test.ts`, `workspace.test.ts` (Runner), `remote.test.mjs`, `session-tree.test.mjs` (Gruppe des PCs, getrennt).
    - Ergebnisse:
      - `npm test` in `pi2web/` mit 1 177 Tests (1 169 bestanden, 8 übersprungen, 0 fehlgeschlagen);
      - `test:slow` grün (14 bestanden);
      - Web-Tests grün (1 952);
      - Typecheck, Lint und LOC-Budget grün.
    - **Abweichungen, offen zur Bestätigung:** T12.4/1–13 in [ABWEICHUNGEN.md](ABWEICHUNGEN.md).

- [x] **T12.5 Delegation**
  - **Umfang:** Tool `remote_task` für Orchestrator-Sessions und Workflow-Node „Remote agent“; die delegierende Session wartet auch über Unterbrechungen und lässt sich abbrechen.
  - **Abnahme:** E2E: Eine Orchestrator-Session delegiert an einen Runner und erhält das Ergebnis, auch nach einer Unterbrechung.
  - **Ergebnis:** Abnahme erfüllt.
    - `modules/remote/src/delegation.ts` (`RemoteDelegation`, im Server als `ctx.remoteTasks`):
      - PC nach Name oder Geräte-ID, Ordner aus seinen erlaubten Ordnern (frei, wenn er nur einen hat); Ablehnungen nennen, was es gibt.
      - Neue Remote-Session über den Prozessmanager, benannt nach der Aufgabe, optional mit Modell und Denkstufe; Aufgabe als erster Prompt, Warten bis `agent_settled` ohne Frist, auch über Verbindungsabbrüche.
      - Stopp per `abort` auf dem Strom: erreichbarer PC bis 10 s, getrennter PC sofort beantwortet, Abbruch nach dem Wiederverbinden.
      - Auswertung der Antwort wie bei Subagents (`@pi2web/shared/run-outcome`).
    - Tool `remote_task`: Bridge `packages/bridge/src/remote-tools.ts` (`remote.tools`, `remote.call`, `remote.cancel`), Server `modules/remote/src/task-tool.ts`; nur für eigene Sessions dieser Maschine bei eingeschaltetem Modus und gekoppeltem PC; Audit `task.delegated`/`task.ended` ohne Text.
    - Workflow-Node „Remote agent“ (`pi.remoteAgent`, `packages/workflows/src/nodes/remote-agent.ts`) über `WorkflowHost.remote`; Auswahllisten `remotePcs`, `remoteFolders`; hinter öffentlichen Daten nur mit „Run (unsafe)“ (Prüfung `public_input_to_remote_agent`, Lauf `public_input_refused`), Warnung bei Datei-/Session-Triggern, abgelehnt auf einer Instanz ohne Passwort.
    - Web: Die Werkzeugkarte öffnet die Remote-Session im Tab wie eine Subagent-Karte (`toolCardSession`).
    - Beschreibung:
      - `pi2web/docs/remote-protocol.md` (Abschnitt „Delegation“);
      - `threat-model-remote.md` R10, neue R24 und R25, Prüfliste;
      - `api-contract.md`, README;
      - PLAN §8 E50.
    - Tests:
      - `src/remote-delegation.integration.test.ts` (Abnahme, echtes pi auf beiden Seiten):
        - Die Orchestrator-Session delegiert; die Verbindung wird mitten im Lauf getrennt, der Lauf endet auf dem PC, die Session wartet und erhält nach dem Wiederverbinden das vollständige Ergebnis;
        - Remote-Session benannt und in der Liste, Audit;
        - Workflow mit „Remote agent“ über die API, Auswahllisten;
        - Stopp, während der PC getrennt ist: sofortige Antwort, der Lauf auf dem PC endet nach dem Wiederverbinden mit `aborted`.
      - `src/remote.test-support.ts`: gemeinsamer Aufbau (Kopplung über Settings auf festem Port); `src/remote.integration.test.ts` (T12.4) nutzt ihn.
      - `modules/remote/src/delegation.test.ts`, `packages/workflows/src/nodes/remote-agent.test.mjs`, `packages/web/lib/subagent-extension.test.mjs`.
    - Ergebnisse:
      - `npm test` in `pi2web/` mit 1 186 Tests (1 178 bestanden, 8 übersprungen, 0 fehlgeschlagen);
      - `test:slow` grün (14 bestanden);
      - Web-Tests grün (1 953);
      - Typecheck, Lint und LOC-Budget grün. Die Wurzel ist unverändert (nur `docs/rewrite`).
    - **Abweichungen, offen zur Bestätigung:** T12.5/1–10 in [ABWEICHUNGEN.md](ABWEICHUNGEN.md).

- [x] **T12.6 Modelle und Netz**
  - **Umfang:** LLM-Zugangsdaten pro Gerät wählbar (eigene Logins oder Modell-Proxy des Orchestrators, Kosten pro Gerät); WireGuard-Schlüssel und -Konfiguration pro Gerät erzeugen.
  - **Abnahme:** Ein Runner ohne eigene `auth.json` arbeitet über den Modell-Proxy; der Schlüssel erscheint nie auf dem Remote-PC.
  - **Ergebnis:** Abnahme erfüllt.
    - Protokoll 1.3 (`packages/remote-protocol/src/model.ts`): Kanal `model` (eine Verbindung pro Anfrage, `call`/`cancel` → `event`/`refused`), Angebot `models` in `session.start`, Ablehnung `not_allowed`; Optionen und Angebot als strikte Listen ohne Schlüssel, Header oder URL.
    - Bridge:
      - auf dem PC registriert `model-proxy.ts` die angebotenen Provider unter ihren IDs, baut die Antwort aus den Events nach und stellt beim Fortsetzen das Modell der Session wieder her;
      - im Kontrollprozess des Orchestrators lässt `model-source.ts` die Anfrage über pi laufen (`model.context`, `model.stream`, `model.abort`, Events `model.event`).
    - Runner `packages/runner/src/model-calls.ts`: Transkript in Stücken, ein Kanal pro Anfrage, höchstens 8 gleichzeitig, Warten auf die Verbindung, Stopp, „Connection lost“ bei Abbruch.
    - Orchestrator:
      - `modules/remote/src/model-settings.ts`: Wahl pro Gerät (`models.json`, ab Werk eigene Logins) und Nutzung pro Gerät und Monat (`model-usage.json`);
      - `model-proxy.ts`: Angebot aus `get_available_models`, Standardmodell; nimmt den Kanal an oder lehnt ihn ab, zählt die Kosten;
      - Route `PUT /api/remote/devices/:id/models`, Audit `device.models`.
    - WireGuard:
      - `packages/remote-tls/src/wireguard.ts`: X25519-Schlüssel im WireGuard-Format, wg-quick-Dateien mit streng geprüften Werten, Einrichtungszeile `p2w-wg:`;
      - Orchestrator `modules/remote/src/wireguard.ts` und `wireguard-routes.ts`: eigener Schlüssel, Peers, Datei `p2w0.conf` zum Herunterladen;
      - Listener binden die Tunneladresse zusätzlich und versuchen es alle 30 s erneut; Umschalten ohne Neustart des Listeners;
      - Runner `pi2web-runner wireguard key|setup`.
    - Web: Settings › Remote mit Modellwahl, Kosten dieses Monats und Tunneladresse pro PC, Abschnitt WireGuard (`RemoteWireGuard.tsx`), Texte in 4 Sprachen.
    - Beschreibung:
      - `pi2web/docs/remote-protocol.md` (1.3, Abschnitte „The orchestrator's models“ und „WireGuard“);
      - `threat-model-remote.md` (R11, neue R26 und R27, §5.5, Prüfliste);
      - `api-contract.md`, README;
      - PLAN §8 E51.
    - Tests:
      - `src/remote-models.integration.test.ts` (Abnahme, echtes pi auf beiden Seiten):
        - Der PC hat weder Modelle noch Logins; das Mock-Modell nimmt nur den geheimen Schlüssel des Orchestrators an;
        - eine neue und eine fortgesetzte Session antworten über den Orchestrator;
        - die Kosten zählen für das Gerät;
        - der Schlüssel steht in keiner Datei des PCs;
        - zurück auf eigene Logins wird die nächste Anfrage abgelehnt.
      - Unit-Tests:
        - `messages.test.ts`;
        - `packages/bridge/src/model-proxy.test.ts`;
        - `packages/runner/src/model-calls.test.ts` und `wireguard.test.ts`;
        - `modules/remote/src/model-proxy.test.ts` und `wireguard.test.ts`;
        - `packages/remote-tls/src/wireguard.test.ts` (Testvektor aus RFC 7748, Injektion in wg-quick) und `extra-hosts.test.ts`.
      - Browser: `src/remote.e2e.test.ts` (Modellwahl und WireGuard in Settings › Remote).
    - Ergebnisse:
      - `npm test` in `pi2web/` mit 1 226 Tests (1 218 bestanden, 8 übersprungen, 0 fehlgeschlagen; im ersten Lauf scheiterte einmal `packages/server/src/debug.test.ts` unter Last, einzeln und im zweiten Lauf grün, ohne Bezug zu T12.6);
      - `test:slow` grün (14 bestanden);
      - Web-Tests grün (1 955);
      - Typecheck, Lint und LOC-Budget grün. Die Wurzel ist unverändert (nur `docs/rewrite`).
    - **Abweichungen, offen zur Bestätigung:** T12.6/1–12 in [ABWEICHUNGEN.md](ABWEICHUNGEN.md).

- [x] **T12.7 pi und Runner pflegen**
  - **Umfang:** `pi install`/`update`/`remove`/`list` über den Kontrollkanal; Bash-Skripte (`install-runner.sh`, `update-pi.sh`, `update-runner.sh`) mit fester Version und SHA-256, zum Herunterladen und vom Runner selbst ausführbar; Runner-Update mit Rückfall auf die alte Version.
  - **Abnahme:** Ein Runner aktualisiert sich auf Anweisung und meldet die neue Version; eine falsche Prüfsumme wird abgelehnt.
  - **Ergebnis:** Abnahme erfüllt.
    - Protokoll 1.4 (`packages/remote-protocol/src/maintenance.ts`): `maintenance.pi` und `maintenance.run`, `install` im Status, feste Ablehnung `MAINTENANCE_OFF`, Grenzen für Quelle, Ausgabe und Skriptgröße.
    - Runner (`packages/runner`):
      - `tar.ts` und `archive.ts`: deterministisches tar.gz des Runners mit seinen Paketen und `zod`, Version aus dem Inhalt;
      - `templates/runner-install.sh` (für `install-runner.sh` und `update-runner.sh`) und `templates/update-pi.sh`, erzeugt von `scripts.ts`: feste Version und SHA-256, Prüfung vor dem Entpacken bzw. Installieren;
      - Starter mit Probelauf (`next`, `trying`, `current`) und Rückfall; `install.ts` (`SelfUpdate`: Bestätigung beim Kontakt, 2 Minuten Frist, Neustart mit Exit 75);
      - `maintenance.ts`: Schalter, pi-Befehle, Skript über den Transferkanal (`transfer.ts`) nur mit passender Prüfsumme, Größe und Version, Audit;
      - CLI `pi2web-runner maintenance on|off` und `version`; Dienst-Vorlagen starten den Starter.
    - Orchestrator (`modules/remote`): `transfers.ts` (Angebote pro Gerät und Auftrag), `maintenance.ts` (Skripte, pi's Prüfsumme per `npm pack`, Aufträge, Audit `device.maintenance`), Routen `GET /api/remote/scripts/:name`, `POST /api/remote/devices/:id/pi` und `…/update`.
    - Web: Settings › Remote zeigt pro PC Runner und pi gegen die Versionen des Orchestrators, „Aktualisieren“ oder das Skript zum Herunterladen, pi-Pakete mit Ausgabe, ein fehlgeschlagenes Update; die Einladung bietet `install-runner.sh`. Texte in 4 Sprachen.
    - Beschreibung: `pi2web/docs/remote-protocol.md` (1.4, Abschnitt „Maintenance“), `threat-model-remote.md` (R13, neue R28 und R29, Prüfliste), `api-contract.md`, README, PLAN §8 E52.
    - Tests:
      - `src/remote-maintenance.integration.test.ts` (Abnahme, echtes pi): Skripte mit passender SHA-256 herunterladen; ein älterer Runner, per `install-runner.sh` installiert und gekoppelt, läuft unter einer Dienst-Attrappe; bei ausgeschalteter Wartung 409; nach `maintenance on` aktualisiert er sich, startet neu und meldet die neue Version; ein zweiter Auftrag ändert nichts.
      - `modules/remote/src/maintenance.integration.test.ts`: Schalter aus (nur `list`), falsche SHA-256 und falsche Version führen nichts aus, eine benutzte Transfer-ID wird abgelehnt, Runner-Update nur als installierte Kopie.
      - `packages/runner/src/scripts.test.ts`: tar, gleiches Archiv für gleichen Inhalt, ein verändertes Zeichen im Skript wird abgelehnt, Bereitstellen und Bestätigen, Rückfall nach einem kaputten Start, `update-pi.sh` mit falscher und richtiger Prüfsumme.
      - Unit-Tests: `messages.test.ts`, `modules/remote/src/maintenance.test.ts`, `runner.test.ts`, `lib/remote.test.mjs`.
      - Browser: `src/remote.e2e.test.ts` (Versionen und Skript auf der Karte).
    - Ergebnisse:
      - `npm test` in `pi2web/` mit 1 238 Tests (1 228 bestanden, 8 übersprungen, 2 fehlgeschlagen: `packages/server/src/debug.test.ts`, wie schon in T12.6 nur unter Last, und das Browser-E2E zum `#`-Zitat mit Zeitüberschreitung; beide einzeln grün, ohne Bezug zu T12.7);
      - `test:slow` grün (14 bestanden);
      - Web-Tests grün (1 956);
      - Typecheck, Lint und LOC-Budget grün. Die Wurzel ist unverändert (nur `docs/rewrite`).
    - **Abweichungen, offen zur Bestätigung:** T12.7/1–12 in [ABWEICHUNGEN.md](ABWEICHUNGEN.md).

- [x] **T12.8 ⛳ E2E Remote**
  - **Umfang:** Orchestrator und Runner in zwei Containern in getrennten Netzen (einmal LAN, einmal über WireGuard); Kopplung, Session, Delegation, Abbruch und Wiederverbinden, Update.
  - ⛳ Dem Nutzer berichten. Das Sicherheits-Review von Remote folgt in T11.1.
  - **Ergebnis:** Beide Szenarien laufen durch.
    - `e2e/remote.test.ts` (in `npm run test:slow`; ohne Docker oder pi übersprungen) mit `e2e/remote/`:
      - `Dockerfile`: Ubuntu 24.04 mit bwrap, iproute2, wireguard-tools und wireguard-go; Node.js und pi kommen vom Testrechner, der Orchestrator hat dazu das Repo, der PC bekommt den Runner nur über `install-runner.sh`;
      - `orchestrator.ts`: das ganze Pi2Web (`src/main.ts`) mit Passwort auf `0.0.0.0` und einem Mock-Modell mit geheimem Schlüssel;
      - `pc-llm.ts`: der eigene Login des PCs, ein zweites Mock-Modell auf dem PC;
      - `docker.ts`, `replies.ts`.
    - Ablauf, je einmal im LAN (ein Netz) und über WireGuard (zwei Netze; nur der UDP-Port des Orchestrators ist am Gateway des PC-Netzes weitergeleitet, seine TCP-Ports erreicht der PC nicht):
      - Kopplung: Ein älterer Runner kommt über `install-runner.sh`, im LAN in einem Schritt mit der Einladung. Über WireGuard wird er erst installiert; dann folgen Schlüssel, Peer, `p2w0.conf` des Orchestrators (mit dem Befehl der Seite übernommen), `wireguard setup` und `wg-quick up`, danach `pair` durch den Tunnel. Prüfcode auf beiden Seiten gleich, Absenderadresse im LAN die des PCs, sonst die im Tunnel. Der Runner läuft unter einer Dienstschleife als normaler Nutzer.
      - Session auf dem PC über die API des Orchestrators: Die Shell läuft in der Sandbox des PCs; sie schreibt im Ordner, und ihr Schreiben ins Home landet nicht auf der Platte. Die Session steht in der Liste mit dem Namen des PCs.
      - Delegation mit `remote_task`: Mitten im Lauf verliert der PC sein Netz. Der Lauf endet auf dem PC, der Orchestrator markiert die Session als getrennt, die delegierende Session wartet. Nach dem Wiederverbinden kommt die ganze Antwort, und die Markierung verschwindet.
      - Modelle des Orchestrators: Eine neue Session auf dem PC antwortet mit dem Modell des Orchestrators. Dessen Schlüssel steht in keiner Datei des PCs, der private WireGuard-Schlüssel des PCs in keiner des Orchestrators.
      - Update: Abgelehnt, solange die Wartung aus ist. Nach `maintenance on` aktualisiert sich der Runner, startet neu (Exit 75) und meldet die Version des Orchestrators.
    - Gefunden und behoben:
      - Remote-Sessions bekamen beim ersten Prompt einen Titel-Lauf mit lokalem pi im Ordner des PCs, der scheiterte (`modules/sessions/src/title.ts`, Test `title.test.ts`);
      - nach der Kopplung durch den Tunnel stand die unerreichbare LAN-Adresse zuerst (`packages/remote-tls/src/runner-pair.ts`, Test in `extra-hosts.test.ts`);
      - bei laufendem Tunnel verschwand der Download von `p2w0.conf`; ein weiterer PC bekam so keinen Tunnel (`RemoteWireGuard.tsx`, Befehl `wg syncconf`, 4 Sprachen).
    - Beschreibung: `pi2web/docs/remote-protocol.md` (WireGuard, Schritte 4 und 5), `threat-model-remote.md` (Prüfliste).
    - Ergebnisse:
      - `e2e/remote.test.ts`: beide grün, viermal hintereinander (LAN rund 70 s, WireGuard rund 2 min), danach keine Container oder Netze übrig;
      - `npm test` in `pi2web/` mit 1 240 Tests (1 238 bestanden, 2 übersprungen, 0 fehlgeschlagen);
      - `test:slow` grün (16 bestanden, davon 2 neu);
      - Web-Tests grün (1 956);
      - Typecheck, Lint und LOC-Budget grün. Die Wurzel ist unverändert (nur `docs/rewrite`).
    - **Abweichungen, offen zur Bestätigung:** T12.8/1–7 in [ABWEICHUNGEN.md](ABWEICHUNGEN.md).

## Phase 14: Umsetzung der Durchsicht (vor T11.2)

Grundlage: [DURCHSICHT.md](DURCHSICHT.md) (Klassen A und B, Entscheidungen vom 2026-12-06). Reihenfolge: Sicherheit zuerst, dann die Klasse-A-Punkte nach Bereich, dann die größeren Entscheidungen als eigene Tasks. „Phase 13“ ist für den Migrationsplan reserviert ([workflow-migration-uipath-n8n.md](../plans/workflow-migration-uipath-n8n.md)). Jede umgesetzte Abweichung bekommt in ABWEICHUNGEN.md den Status „umgesetzt (T14.x)“.

- [x] **T14.1 Sicherheitsfixes** (neue Fehler 1–4 der Durchsicht, T11.1/7, T8.1/11)
  - **Umfang:**
    - Runner sperrt Agent-, Installations-, SSH- und GnuPG-Ordner im Dateibaum, auch bei `--folder ~`; Warnung beim Koppeln.
    - Subagent mit `mcp: on` ohne Extensions lädt `builtin:mcp` und `builtin:tool-search` ausdrücklich.
    - Flag `publicInput` für Node-Typen; IMAP- und Telegram-Trigger setzen es.
    - MCP-Auswahl im Agent-Node fail closed: `--no-mcp` und die gewählten Server über die Bridge.
    - Einladung über stdin.
    - Projekt-Vorgabe der Sandbox wendet der Server an.
  - **Abnahme:** Tests je Fix (der MCP-Fix gegen echtes pi); Typecheck, Lint, LOC, `npm test` und Web-Tests grün.
  - **Ergebnis:** Abnahme erfüllt.
    - Runner: `packages/runner/src/protected.ts` nennt die gesperrten Ordner. `FileScope` kennt `denied`: Dateibaum, Links, Git-Status und -Diff lassen sie aus.
    - `pair` liest die Einladung von stdin und lehnt ein Argument ab. Die Befehle in Settings › Remote lauten `printf '%s\n' '<Einladung>' | …`.
    - Die Schalter für `builtin:mcp` und `builtin:tool-search` liegen jetzt in `@pi2web/pi-config` (`builtinSwitches`). Der Server reicht sie beim Start an Subagents und Agent-Nodes weiter.
    - Agent-Node mit gewählten MCP-Servern: `--no-mcp`, und die Bridge lädt pi's MCP-Extension nur mit diesen Servern (`packages/bridge/src/mcp.ts`), siehe T14.1/1.
    - `publicInput` im Node-Typ, auch im Plugin-SDK; IMAP, Telegram und GitHub setzen es (T14.1/2).
    - Projekt-Vorgabe der Sandbox: die Regel in `@pi2web/shared/sandbox-project`, für Seite und Server; das Sandbox-Modul reicht sie über `src/modules.ts` an das Chat-Modul (T14.1/3).
    - Abweichungen: T14.1/1–3; T8.1/11, T9.3/4 und T11.1/7 erledigt. PLAN §8 E54.
    - Ergebnisse: Typecheck, Lint, LOC-Budget und Architekturprüfung grün; `npm test` 1 414 Tests, 1 412 bestanden, 2 übersprungen; Web-Tests 1 903 grün.
- [x] **T14.2 Mindestversionen und Verteilung**
  - pi ≥ 1.8.0 (`MIN_PI_VERSION`, CI, die Bridge prüft `VERSION`); Node ≥ 22.21.
  - `NODE_USE_ENV_PROXY` aus pi's `httpProxy` (T6.6/1).
  - Update-Prüfung entfernen (`/api/app-update`, Hinweis in Settings).
  - S10 in threat-model.md als nicht zuordenbar (T11.1/1).
  - Textkorrekturen in ABWEICHUNGEN.md (Liste in DURCHSICHT.md).
  - **Ergebnis:** erledigt.
    - `MIN_PI_VERSION`, `parseVersion` und `compareVersions` stehen in `@pi2web/shared/pi-version`. `checkPi` nutzt sie, ebenso die Bridge: `importPiSdk()` (`packages/bridge/src/pi-sdk.ts`) gibt pi's SDK nur ab 1.8.0 heraus. CI installiert pi 1.8.0; `engines` und der Runner verlangen Node 22.21.
    - Proxy: `proxyLaunchEnv` in `@pi2web/pi-config` und `src/proxy-launch.ts`. Settings zeigt „Gilt für Pi2Web nach einem Neustart“, solange die Einstellung nicht die ist, mit der der Server lief (T14.2/1).
    - Die Update-Prüfung ist entfernt: Route, Dienst, Hinweis auf der Startseite, Texte und Stile.
    - ABWEICHUNGEN: Texte von T9.2/8, T12.0/6, T12.1/7 und T12.4/9 berichtigt. T12.1/4 und T12.2/1 sind erledigt, T9.2/10 ist keine Abweichung. T6.6/2, T10.1/2 und T11.1/1 sind entschieden, T6.6/1 ist erledigt. Die Übersicht wird jetzt aus den Einträgen gezählt.
    - Berichtigt: Der Kommentar in `completion-push.ts` nannte Workflow- und Builder-Sessions „wie Pi Web“ (T10.1/6); `sequence.ts` versprach einen Puffer auf der Festplatte. Die Doku nennt keinen QR-Code mehr.
    - Den zweiten Start mit Proxy von Hand geprüft: `restartPending` ist danach falsch, Node meldet seinen Proxy-Agenten.
    - Ergebnisse: Typecheck, Lint, LOC-Budget und Architekturprüfung grün; `npm test` 1 421 Tests, 1 419 bestanden, 2 übersprungen; Web-Tests 1 903 grün.
- [x] **T14.3 Modelle und Login über pi's SDK**
  - T3.5/1, T6.1/1–4, T6.2/1–5 (Login über `ModelRuntime`, llama.cpp), T9.3/7.
  - **Ergebnis:** Die Bridge führt pi's Login mit `ModelRuntime` im Kontrollprozess aus (`auth-login.ts`, Ereignisse `auth.event`, Antworten `auth.answer`); Pseudo-Terminal, `login-output.ts` und `script` sind entfallen, llama.cpp lässt sich mit Serveradresse einrichten. Katalog-Refresh je Provider über `models.fetch`; nach models.json, Refresh oder Login liest jedes lokale pi seine Modelle neu (`models.reload`). Anzeigenamen über `auth.providerNames`, HTTP-Status im Modelltest über `after_provider_response`, Preise in `models_list`. Abweichungen: T14.3/1–2; Sicherheit: PLAN §8 E56.
- [x] **T14.4 Sessions**
  - T4.3/1–3 (Kopie über eine eigene `SessionManager`-Instanz), T7.3/1, T7.2/1 Zweig-Zusammenfassung, T10.1/10–11.
  - **Ergebnis:** Neue Bridge-Anfrage `session.copy` (`packages/bridge/src/session-copy.ts`, Server: `copySessionBranch`): Fork ab Nachricht, `/clone` (jeder Zweig), Sidebar-Fork und Side-Chat kopieren nur den Zweig, auch während eines Laufs, ohne den pi der Quelle; `--fork`, `replaceSession` und `detachPages` sind entfallen. Zweigwechsel mit Zusammenfassung (Schalter im Zweig-Navigator, `navigate_tree { summarize }`). Debug-Panel: „fork“/„clone“ während einer Kopie, die Start-Historie vergisst keine laufende Session. Abweichungen: T14.4/1–4; Sicherheit: PLAN §8 E57.
- [x] **T14.5 Skills, Plugins, MCP**
  - T6.3/1–2, T6.4/1, T6.5/1–4, T6.5/6–7 (MCP-Test als kurzer pi-Prozess mit Bridge), T6.6/3, T9.5/4.
  - **Ergebnis:** Neue Bridge-Anfragen im Kontrollprozess: `resources.resolve` (pi's `DefaultPackageManager.resolve()`, `listConfiguredPackages()`), `skills.list` (pi's `loadSkills()` über die Pfade des Resolvers, mit Diagnosen) und `mcp.test` (pi's `McpServerConnection` im echten Agent-Ordner); Server: `piResources`, `piSkills`, `processes.inspect()` entfällt. Settings › Plugins zählt über den Resolver, Settings › Skills zeigt pi's Ladefehler und fehlende Pakete, die Built-in-Schalter kommen aus dem Resolver (Subagents fail closed). MCP-Test mit Beschreibung und `readOnly`, `hostInactive` aus den offenen Sessions, Sandbox-Zeile ausgeblendet. Skills: CLI-Suche und git-Fallback (`skill-git-check.ts`). Live-Warming-Hinweise über `entry_appended`; Workflow-Plugins laden nach einer Paketänderung neu. Abweichungen: T14.5/1–6; Sicherheit: PLAN §8 E58.
- [x] **T14.6 Subagents**
  - T7.3/4 (mit Worktree und `extensions:`), T7.3/5, T7.3/8, T7.3/9, T7.3/11, `appendUsage` (T12.5/9).
  - **Ergebnis:** Der Lauf eines Kindes liegt in seiner Bridge (`subagent-run.ts`): Auftrag wörtlich über `pi.sendUserMessage`, `max_turns` mit Abschluss-Anweisung und pi's `terminate`, Ergebnis aus den Einträgen des Laufs mit `context_edit`-Projektion (`runMessages`), Nutzung je Modell (`@pi2web/shared/run-usage`). Berichte steuert die Bridge des Elternteils bei `turn_end` hinein (`subagent-reports.ts`), sonst Follow-up nach `agent_settled`. Nutzung über pi's `appendUsage` (`usage.append`, `kind` `subagent` bzw. `remote-task` für `remote_task`). Neue Kinder: `ext:`-Selektoren filtert die Bridge des Kindes (`subagent-tools.ts`, `extension-selectors.ts`, Namen in `@pi2web/shared/extension-names`); `skills:` und `extensions:` löst pi's Resolver nach Namen auf (`modules/subagents/src/services/resources.ts`, `SubagentResolver`), Code mode `on`/`inherit`, `inherit_context` und `input_files` liest die Bridge des Elternteils (`subagent.prepare`); Chat-only mit Code mode oder MCP wird abgelehnt. Worktree-Isolation (`isolation.ts`, `pi-web-agent-<uuid>`, Entfernen ohne `--force`, Text wie Pi Web); die Sandbox gibt einem verknüpften Worktree das `.git` des Haupt-Repos schreibbar frei (`linkedWorktreeGitDir`). Eine Alt-Extension `pi-subagents` meldet die Session beim Start (`legacy.ts`). Tests: `src/subagent-runs`, `subagent-launch`, `subagent-worktree` (auch in bwrap), `subagent-legacy` gegen das echte pi, `remote-delegation` (Nutzung), Unit-Tests in Bridge, Shared, Git und Subagents. Abweichungen: T14.6/1–8, T7.3/4–5, T7.3/8–9, T7.3/11 erledigt; Sicherheit: PLAN §8 E59.
- [x] **T14.7 Freigaben und Sandbox**
  - T7.4/1, T7.4/3, T7.4/5, T8.1/1, T8.1/3, T8.1/8–10, T12.3/4, `pi2web-runner sandbox|approvals on|off` (T12.3/2).
  - **Stand (Teil 1, Freigabe-Regeln):** Regeln mit optionalem Projekt (`project`, Feld „Alle Projekte“ in Settings › Freigaben), gültig im Projekt, darunter und in seinen verknüpften Worktrees (`projectFolders` in `@pi2web/git`, `ProjectFolderCache`). „In dieser Session erlauben“ gehasht je Session im Zustandsordner (`SessionAllowances` in `@pi2web/permissions`), über Neustarts, für Server und Runner; Aufräumen gelöschter Sessions beim Start. Chat only nennt ein Extension-Modell beim Ablehnen (`modules/chat/src/services/model-choice.ts`) und beim Start einer umgestellten Session (`packages/bridge/src/chat-only-model.ts`). Tests: `src/chat-only-model` und `src/permissions` gegen das echte pi (Freigabe nach Neustart), `permissions.e2e` (Regel mit Projekt in der Oberfläche), Unit-Tests in Permissions, Bridge und Runner. Abweichungen: T14.7/1–4; Sicherheit: PLAN §8 E60.
  - **Stand (Teil 2, Werkzeuge außerhalb der Sandbox, T8.1/1):** Die Bridge erkennt Extension- und MCP-Werkzeuge (`outside-tools.ts`) und meldet sie in einer Sandbox-Session mit `outsideSandbox`; Server- und Runner-Gate fragen dann („Allow … outside the sandbox?“), gemeinsame Anfrage-Schemas und Dialogtitel in `@pi2web/permissions` (`gate-request.ts`). Schalter `outsideTools` in Settings › Sandbox. Tests: `src/sandbox-outside-tools` gegen das echte pi in bwrap, Unit-Tests in Bridge, Permissions und Sandbox. Abweichungen: T14.7/5; Sicherheit: PLAN §8 E61.
  - **Stand (Teil 3, Sandbox-Pfade, T8.1/3 und T8.1/8):** `/mnt`, `/media`, `/srv` verborgen; heikle Orte (`packages/sandbox/src/sensitive.ts`) in Schreib-Freigaben nur lesbar, auch fehlende (unter Linux über einen oben schreibgeschützten Elternordner), Socket-Ordner in Freigaben verborgen; Freigaben dürfen Dateien sein. `sandbox.json` bekommt `writableSensitive` (Pfade oder Muster), freigegebene Ordner dürfen Muster sein (`@pi2web/shared/path-glob`, Auflösung in `modules/sandbox/src/services/grant-patterns.ts`). `GET /api/sandbox/settings` nennt die vorhandenen heiklen Orte und die Werkzeug-Ordner der Home (`sandbox-places.ts`); Settings › Sandbox zeigt Vorschlags-Knöpfe und je heiklem Ort in einer Freigabe einen Schalter (`SandboxSensitivePlaces.tsx`), die Warnungen richten sich nach den freigegebenen Orten. Tests: `packages/sandbox/src/sensitive.test.ts` (auch in echtem bwrap), `src/sandbox-sensitive` gegen das echte pi in bwrap, `sandbox.e2e` (Vorschlag und Schalter in der Oberfläche), Unit-Tests in Shared, Bridge, Sandbox-Modul und Web. Abweichungen: T14.7/6–7; Sicherheit: PLAN §8 E62.
  - **Stand (Teil 4, Ordner je Session und Durchsuchen, T8.1/9 und T8.1/10):** Der Session-Eintrag `pi2web:sandbox` nimmt eigene Ordner auf (`folders`, `packages/sandbox/src/setting.ts`); die Bridge gewährt sie zusätzlich zu den Ordnern des Servers, `set_sandbox` und `/api/agent/new` nehmen sie an (ohne `folders` bleiben sie). Im Composer öffnet das Sandbox-Menü „Ordner dieser Session“ (`SandboxSessionFolders.tsx`); jede Ordnerzeile dort und in Settings › Sandbox hat „Durchsuchen…“ (`BrowseFolderButton.tsx` mit dem Ordner-Dialog). Tests: `src/sandbox.integration` (eigene Ordner gegen das echte pi in bwrap, nur für diese Session, über Neustart, zurückgenommen), `sandbox.e2e` (Ordner im Composer per Durchsuchen gewählt, Befehl schreibt hinein), Unit-Tests in Sandbox und Bridge. Abweichungen: T14.7/8; Sicherheit: PLAN §8 E63.
  - **Stand (Teil 5, Runner, T12.3/2 und T12.3/4):** `runner.json` bekommt `sandboxFolders` und `outsideTools`; der Runner beantwortet `sandbox.folders` daraus (`sandboxGrants` in `settings.ts`) und setzt nach einer lokalen Änderung jede laufende Sandbox neu auf (`Runner.settingsChanged`, `RunnerSession.refreshSandbox`). Neue Befehle `pi2web-runner sandbox [on|off]`, `sandbox folders [add <pfad> [--write] | remove <pfad>]`, `sandbox outside-tools [ask|allow]` und `approvals [on|off]` (`rights-commands.ts`). Tests: `src/remote-sandbox` gegen das echte pi in bwrap auf dem Runner (Freigabe erreicht die Session, Rücknahme die laufende), `rights-commands.test.ts`. Abweichungen: T14.7/9; Sicherheit: PLAN §8 E64.
  - **Ergebnis:** Alle Punkte aus T14.7 umgesetzt (Teile 1–5, je ein Commit): Freigabe-Regeln mit Projekt und Session-Freigaben über Neustarts (E60), Chat only nennt Extension-Modelle, Nachfrage vor Werkzeugen außerhalb der Sandbox (E61), heikle Orte, Muster, Werkzeug-Vorschläge und verborgene Laufwerke (E62), Sandbox-Ordner je Session und „Durchsuchen…“ (E63), Freigabeliste und Schalter auf dem Runner (E64). Abweichungen T14.7/1–9; erledigt: T7.4/1, T7.4/3, T7.4/5, T8.1/1, T8.1/3, T8.1/8, T8.1/9, T8.1/10, T12.3/2, T12.3/4. Typecheck, Lint, LOC-Budget grün; `npm test` bis auf das bekannte, allein grüne `fork.e2e` grün; Web-Tests grün.
- [x] **T14.8 Workflows**
  - T9.1/2, T9.2/2, T9.3/1, T9.3/3, T9.3/6, T9.3/10, T9.4/1, T9.4/7, T9.5/5, T9.5/9, T9.6/2.
  - **Stand (Teil 1):** T9.2/2, T9.4/1, T9.4/7 erledigt.
    - Restore-Route wieder da (`modules/workflows`: `RestoreBody`, `WorkflowActions.restore`), Test in `routes.test.ts`.
    - `P2W_PUBLIC_PORT` ist standardmäßig `P2W_PORT + 1` (`packages/server/src/config.ts`), Test in `config.test.ts`; README und api-contract nachgezogen.
    - Ohne öffentliche Adresse nennt die Workflow-Antwort `unreachableNodes` (Regel in `packages/workflows/src/triggers/public-links.ts`, die auch `isPublicInputNode` nutzt); der Editor zeigt sie als Hinweis. Tests in `public-input.test.mjs` und `routes.test.ts`.
  - **Stand (Teil 2):** T9.5/9, T9.6/2 (Fehlercode), T9.5/5, T9.1/2 erledigt.
    - OAuth2-Rücksprung: RFC-6749-Fehlercodes in der Meldung (`packages/workflows/src/http/oauth2-errors.ts`, Token-Fehler tragen ihn in `details.oauthError`), Tests in `oauth2-routes.test.ts`.
    - Ein Transkript-Konverter: `modules/chat/.../session-markdown.ts` liegt jetzt als `@pi2web/session-files/markdown`, der zweite in `modules/sessions` ist weg; der Pi-Session-Node nutzt Pi Webs Grenzen.
    - `apply_patch` in `writtenFiles`: Regel in `@pi2web/shared/apply-patch-paths`, Werkzeugnamen in `@pi2web/shared/tool-names` (aus dem Web hierher verschoben); Chat und Agent-Node nutzen beide. Tests in `apply-patch-paths.test.ts` und `written-files.test.mjs`.
  - **Stand (Teil 3):** T9.3/6 erledigt.
    - Workflow-Pool im ProcessManager (`packages/server/src/process-pool.ts`): eigenes Limit aus `maxAgentProcesses` (Workflows › Settings), außerhalb von `P2W_MAX_PROCESSES`; ein voller Pool beendet erst eine untätige Agent-Session, sonst wartet der Start bis zum Zeitlimit des Nodes (`CreateAgentSessionInput.wait`), dann `agent_timeout`.
    - Behoben: eine gemerkte Session verlor ihre Datei, wenn pi für sie nicht startete (`agent-driver.ts`, `fresh`).
    - Tests: `process-pool.test.ts`, `src/workflow-agent-pool.integration.test.ts` (echtes pi).
  - **Stand (Teil 4):** T9.3/3 erledigt.
    - `workflowRunLaunch` (`@pi2web/shared/workflow-session`) nimmt pis aufgelöste Listen wie `subagentLaunch`; `session-relation.ts` löst Skills und Extensions nach Namen für beide über denselben Resolver auf; Pi Webs `extensionToolSelectors` werden beim Lesen zu `extensionTools`.
    - Die Bridge engt die Extension-Werkzeuge auch für Workflow-Agents ein (`subagent-tools.ts`, erster workflow-run-Eintrag).
    - Tests: `workflow-session.test.ts`, `subagent-tools.test.ts`, `src/workflow-agent-resources.integration.test.ts` (echtes pi).
  - **Stand (Teil 5):** T9.3/10 erledigt.
    - Gegen das echte pi: A3.1 (Profil mit zwei Subagents auf den Modellen ihrer Nodes, Skill und MCP-Server nach Namen), `forkTemplate`, Fenster-Gedächtnis, Structured-Output-Korrektur, Fallback-Modell, persistente Session, Worktree, Budget (`src/workflow-agent-a3*.integration.test.ts`) und die Golden-Prompts A3b.1 mit Pi Webs aufgezeichneten Schritten (`src/workflow-builder-golden.integration.test.ts`).
    - Gemeinsame Helfer der Agent-Tests in `src/workflow-agent.test-support.ts`; die älteren Agent-Tests nutzen sie.
  - **Stand (Teil 6):** T9.3/1 erledigt.
    - Der Builder lädt Extensions wie ein Chat (`builderLaunch` ohne `--no-extensions`): ihre Modelle, Befehle und Hooks wirken; ihre Werkzeuge nicht, weil pi nur die Werkzeuge auf `--tools` registriert, auch wenn eine Extension `setActiveTools` ruft. Das Builder-Panel ist der volle Session-Chat, Dialoge, Widgets und `/`-Befehle der Extensions erscheinen dort. Sicherheit: PLAN §8 E65.
    - Vorschläge (nicht umgesetzt): lesende Extension-Werkzeuge (Websuche, Doku) per Einstellung für den Builder freigeben; Prompt-Vorlagen der Person als Befehle im Builder.
    - Test: `src/workflow-builder-extensions.integration.test.ts` (echtes pi; mit `--no-extensions` rot).
  - **Ergebnis:** Alle Punkte aus T14.8 umgesetzt (Teile 1–6, je ein Commit): Restore-Route, öffentlicher Port `P2W_PORT + 1` und Hinweis auf unerreichbare Nodes, RFC-6749-Codes beim OAuth2-Rücksprung, ein Transkript-Konverter, `apply_patch` in `writtenFiles`, eigener Workflow-Pool mit Warten bis zum Zeitlimit, Ressourcen-Snapshot wie bei Subagents, Agent- und Golden-Prompt-Tests gegen echtes pi, Builder mit Extensions (E65). Erledigt: T9.1/2, T9.2/2, T9.3/1, T9.3/3, T9.3/6, T9.3/10, T9.4/1, T9.4/7, T9.5/5, T9.5/9, T9.6/2. Nebenbei behoben: eine gemerkte Agent-Session verlor ihre Datei, wenn pi nicht startete. Typecheck, Lint, LOC-Budget grün; `npm test` bis auf das bekannte, allein grüne `fork.e2e` grün; Web-Tests grün.
- [x] **T14.9 Plugin-Prozess für Workflow-Plugins** (T9.5/3, W4)
  - **Ergebnis:** Alle Workflow-Plugins laufen in einem eigenen Kindprozess (`packages/workflows/src/plugins/process/`). T9.5/3 erledigt.
    - Verbindung: Pipe als fd 3, Rahmen mit Längenpräfix, v8-serialisiert. Ein Relay-Worker je Seite hält die Pipe, so beantwortet eine Seite, die synchron wartet (`Atomics.wait`), Rückfragen der anderen ohne Verklemmung.
    - Die Engine registriert Stellvertreter: `execute`/`dryRun`, Trigger, Webhooks und Credential-Funktionen sind Aufrufe in den Prozess; Ports, Ausgangsnamen, Webhook-Angaben, `migrate` und `nextRunAt` synchrone Aufrufe mit 2 s Frist. Kontext-Rückrufe (Parameter, Ausdrücke, Credentials, HTTP, Binärdaten, Unter-Workflows, Trigger-Zustand) laufen über Scopes im Server und werden mit Zod geprüft; Antworten des Prozesses ebenso.
    - Absturz, Endlosschleife, hängender synchroner Aufruf: Wächter (Ping 5 s, Frist 10 s), Neustart mit Wartezeit (1 s bis 30 s), die letzte Ladung wiederholt sich und aktiviert die Workflows mit Plugin-Typen neu. Laufende Nodes schlagen fehl, der Server läuft weiter. Ohne Server beendet sich der Prozess selbst.
    - Umgebung ohne `P2W_*`/`PI_WEB_*` (S13). Sicherheit: PLAN §8 E66, Bedrohungsmodell W4. Abweichungen: T14.9/1–4.
    - Tests: `rpc-endpoint.test.ts`, `plugin-process.test.ts` (Parameter, Ausdrücke, statische Daten, Hinweise, Ports, Fehler, Warten, Credentials, Absturz, Trigger nach Absturz, Endlosschleife, Wächter), die bestehenden Plugin-, Loader- und Bundled-Plugin-Tests laufen über den Prozess.
- [x] **T14.10 Code-Node in der OS-Sandbox** (T11.1/3, W3)
  - **Ergebnis:** JavaScript und Python laufen je Lauf in einem eigenen Prozess in der OS-Sandbox der Sessions (`packages/workflows/src/code/code-sandbox.ts`, `run-child.ts`; `@pi2web/sandbox`). T11.1/3 erledigt.
    - Sichtbar: das System nur lesend, ein leerer eigener Temp-Ordner, nur lesend Interpreter und erlaubte Module; verborgen Homes, pi's Ordner, Pi2Webs Zustand. Netz nur mit dem neuen Schalter „Network access“ der Node.
    - Ohne Sandbox-Programm läuft der Code ohne Sandbox im eigenen Prozess und die Node warnt.
    - JavaScript braucht keinen Worker-Pool mehr; Python und JavaScript teilen den Prozess-Lauf (Zeitlimit, Abbruch, Ausgabegrenze, Ergebniszeile).
    - Sicherheit: PLAN §8 E67, Bedrohungsmodell W3. Abweichungen: T14.10/1–4.
    - Test: `code-actions.test.mjs` „W3“ (Ausbruch aus `vm`: kein Zustandsordner, keine Home, kein `P2W_*`, Netz nur mit Schalter, beide Sprachen; mit abgeschalteter Sandbox rot).
- [x] **T14.11 Remote**
  - T12.4/5–7, T12.4/13, T12.5/1, T12.5/5, T12.6/9, T12.7/3, T12.7/7, T12.8/1, T11.1/6 mit T12.6/3 (Monatsbudget pro Gerät).
  - **Stand (Teil 1):** T12.7/7, T12.7/3, T12.6/9 erledigt.
    - Ein Update hält neue Sessions zurück, wartet bis zu 4 Minuten auf arbeitende, beendet die untätigen und führt dann das Skript aus (`packages/runner/src/maintenance.ts`, Test `maintenance.test.ts`).
    - `install-runner.sh` nennt ohne passendes Node.js den Installationsweg je System (Test in `scripts.test.ts`).
    - Anleitung Router, DynDNS, CGNAT und Tailscale/Headscale: `pi2web/docs/remote-tunnel.md`; README-Befehle lesen die Einladung von stdin.
  - **Stand (Teil 2):** T12.8/1, T11.1/6, T12.6/3 erledigt.
    - Remote-Titel: Protokoll 1.5 mit Methoden auf einer laufenden Session (`packages/remote-protocol/src/session-methods.ts`); `session.title` geht vom Runner an die Bridge der Session (`packages/bridge/src/session-title.ts`), die das Modell der Session fragt. Die Titelregeln liegen in `@pi2web/shared/session-title`, `auto-title.ts` fragt für Remote-Sessions `ctx.remote.title`.
    - Monatsbudget pro PC: `ModelSettings.setBudget`/`budgetReached`, Ablehnung im `ModelProxy`, `PUT /api/remote/devices/:id/budget`, Feld in Settings › Remote (`RemoteBudget.tsx`).
    - Sicherheit: PLAN §8 E68, Bedrohungsmodell Remote R11. Abweichungen: T14.11/1–2.
    - Tests: `session-title.integration.test.ts` (echter Runner und pi, Mock-LLM), `model-proxy.test.ts` (Budget), `auto-title.test.ts`, `remote.test.mjs`.
  - **Stand (Teil 3):** T12.4/5 erledigt.
    - `session.tools.*` und `session.sandbox.*` (Protokoll 1.5) gehen an die Bridge der Session auf dem PC (`packages/runner/src/session-methods.ts`); auf dem Orchestrator `modules/remote/src/services/session-methods.ts`, im Chat `modules/chat/src/services/remote-commands.ts`. Das Sandbox-Menü blendet für Remote-Sessions Ordner und Projektvorgabe aus.
    - Abweichung T14.11/3. Test: `session-methods.integration.test.ts` (echter Runner und pi; Pflicht-Sandbox bleibt an, Audit-Log).
  - **Stand (Teil 4):** T12.4/7 erledigt.
    - `models.list` (Protokoll 1.5, `packages/runner/src/pc-models.ts`): ein kurzes pi auf dem PC listet dessen Modelle im Format des Angebots (`buildOffer` liegt jetzt in `@pi2web/remote-protocol`, `pc-models.ts`). Der Modell-Selektor nimmt für einen neuen Remote-Ordner `modules/remote/src/services/pc-model-list.ts`.
    - Abweichung T14.11/4. Test: `pc-model-list.integration.test.ts` (eigene Logins, Angebot, kein Schlüssel auf der Leitung).
  - **Stand (Teil 5):** T12.4/6 (ohne Löschen, entschieden) und T12.4/13 erledigt.
    - `session.copy`, `session.action.prepare|outcome` (Protokoll 1.5): Fork, Klonen und `navigate_tree` macht pi auf dem PC; `runBridgeAction` nimmt dafür einen Kanal (`BridgeActionChannel`), lokal die eigene Bridge, remote die des PCs.
    - HTML-Export und #-Verweise lesen die Session-Datei vom PC. Das Token-Muster für #-Verweise liegt nur noch in `@pi2web/shared/session-reference-token` (vorher doppelt im Chat-Modul) und kennt Remote-Ids.
    - `sessions.search` auf dem Runner (`workspace.ts`), auf dem Orchestrator `RemoteReads.search`; `SessionListService.search` mischt die Treffer ein.
    - Abweichungen T14.11/5–6. Tests: `session-copy.integration.test.ts`, `remote-search.integration.test.ts` (echter Runner und pi), `session-export.test.ts`, `session-reference.test.ts`.
  - **Stand (Teil 6):** T12.5/1 und T12.5/5 erledigt.
    - `remote_task` mit `run_in_background` und `wait_timeout` (`modules/remote/src/services/task-tool.ts`); Antworttexte in `task-answer.ts`. Ein Lauf, der seinen Aufruf überdauert, berichtet über `subagent.report` der Bridge (`pi2web:remote-task-notification`, `@pi2web/shared/remote-task`).
    - Offene Delegationen in `delegations.json` (`models/delegation-store.ts`); `delegation-reports.ts` folgt ihnen nach einem Neustart wieder und berichtet.
    - Abweichungen T14.11/7–8. Tests: `delegation-reports.integration.test.ts` (echter Runner und pi: Hintergrund, abgelaufene Wartezeit, Neustart mit beendetem und laufendem Lauf), `delegation.test.ts`.
  - **Ergebnis:** Alle Remote-Punkte der Durchsicht sind umgesetzt: Update wartet auf arbeitende Sessions, Node-Hinweis, Tunnel-Anleitung, Titel auf dem PC, Monatsbudget, Werkzeuge und Sandbox, Modelle vor dem Start, Fork/Klonen/`navigate_tree`/Export/#-Verweise/Suche, `remote_task` im Hintergrund und über einen Neustart. Protokoll 1.5. Löschen von Remote-Sessions bleibt 409 (entschieden). Abweichungen T14.11/1–8.
- [x] **T14.12 Ebene „PC“ in der Sidebar** (T12.4/2)
  - **Ergebnis:** Neue Zeilenart `device` über den Ordnern eines PCs (`packages/web/lib/session-tree/devices.ts`, `build.ts` mit `pushGroupRows`), zuklappbar mit Laufzählern; die Zeilen darunter rücken ein (`is-on-device`). T12.4/2 erledigt, Abweichung T14.12/1.
    - Tests: `session-tree.test.mjs` (Reihenfolge, Zuklappen, angehefteter Ordner ohne Session), `remote.e2e.test.ts` (PC-Zeile in der echten Oberfläche).
- [x] **T14.13 Auf Remote-PCs schreiben und Worktrees** (T12.4/3)
  - **Ergebnis:** Der Dateibaum ändert die erlaubten Ordner eines PCs über dieselben Routen wie lokal: neuer Ordner, Umbenennen/Verschieben, Löschen, Hochladen (mit Konfliktfrage), dazu `@`-Index, DOCX-Vorschau und Git-Worktrees. Protokoll 1.6 (PLAN E69, Bedrohungsmodell R30). T12.4/3 erledigt, Abweichungen T14.13/1–3.
    - Protokoll: `packages/remote-protocol/src/workspace-write.ts` (`files.mkdir|move|delete|uploadCheck|upload|index`, `worktree.list|add|remove`), Fehlercode `conflict`.
    - Runner: `workspace-write.ts` (Prüfungen von `@pi2web/files`, geschützte Ordner, Audit-Log), `uploads.ts` (Stücke in einen privaten Ordner neben dem Ziel), `remote-worktrees.ts` (nur unter `<repo>-worktrees` in einem erlaubten Ordner).
    - Orchestrator: `modules/remote/src/services/remote-files.ts` und `controllers/workspace-write-routes.ts`; `device-ask.ts` gemeinsam mit `remote-workspace.ts`. Das Projekt eines Remote-Ordners liest `remoteProjectRoot` (`@pi2web/shared/remote-ids`) aus dem Pfad, für Sidebar-Zeilen, Ordnerprüfung und Worktree-Liste gleich.
    - Dabei zusammengelegt: das Lesen des Upload-Formulars (`readUploadForm` in `@pi2web/server`), die Dokument-CSP (`documentCsp`, `frameAncestorsCsp` in `@pi2web/server`), die DOCX-Vorschau (`@pi2web/files/docx`, mammoth dort) und ihr Testdokument (`@pi2web/files/testing`).
    - Tests: `packages/runner/src/workspace-write.test.ts`, `src/remote-files.integration.test.ts` (ganzes Programm, echter Runner), `remote-ids.test.ts`, `messages.test.ts`.
- [x] **T14.14 Rest**
  - T11.1/2 (Remote-Bilder auf Klick), T11.1/5 (KaTeX per Override), T5.2/1 (`--ignore-submodules=dirty`).
  - **Ergebnis:** T5.2/1, T11.1/2 und T11.1/5 erledigt, Abweichungen T14.14/1–2.
    - Git: `packages/git/src/status.ts` mit `--ignore-submodules=dirty`; `submodules.test.ts` zeigt den geänderten Submodul-Commit und, mit einer Filter-Falle in der Konfiguration des Submoduls, dass dort kein Prozess läuft (mit `=none` schlägt er fehl).
    - Remote-Bilder: `remoteImage()` (`lib/markdown/links.ts`) und `components/RemoteImageLink.tsx` für Markdown-Bilder und Bildblöcke mit URL; Tests in `MarkdownBody.test.mjs`.
    - KaTeX: Override auf 0.18.10 (0.18.11 ist auf npm veraltet), `npm audit` ohne Befunde; Formeln mit dem gebauten CSS im Browser geprüft. `docs/dependencies.md`, `docs/threat-model.md`.
- [x] **T14.15 Entwurf: Oberflächen fremder Extensions** (T1.6/1)
  - Entwurf in `docs/plans/`, keine Umsetzung.
  - **Ergebnis:** `docs/plans/extension-ui-adapters.md`. Erkennen ohne Hack über das dokumentierte `ui_prompt_start` (`kind: "custom"`), das pi auch im RPC-Modus sendet; Zuordnung über `sourceInfo` (Werkzeug) und den Prompt, den der Server geschickt hat (Befehl). Meldung im Verlauf; „Für Pi2Web anpassen“ erzeugt in einer Builder-Session eine Adapter-Extension: Pi2Webs fester Baustein `withCustomUi` plus eine erzeugte Zuordnung auf Dialoge. Geladen wird sie nur in Pi2Web-Sessions (`--no-extensions` mit ersetztem Original) und nur, solange Hash und Version der Extension stimmen. Fünf offene Fragen, Tasks E1–E7.
- [x] **Abschluss Phase 14: ganzer Testlauf**
  - **Ergebnis:** Die zwei roten Tests waren nicht wacklig.
    - `fork.e2e` (seit T14.7 als „wacklig“ geführt) zeigte einen echten Fehler: Ein `/clone` während des Starts der Session meldete „Cannot clone an empty or unsaved session“. Der Prozessmanager meldete den Prozess an, bevor pi mit `get_state` die Sitzungsdatei nannte. Eine Session, die aus ihrer Datei geöffnet wird, kennt die Datei jetzt von Anfang an (`packages/server/src/processes.ts`, Unit-Test in `processes.test.ts`); 8 von 8 Läufen grün.
    - `remote-models.integration` zählte noch nicht die Titelanfrage, die der Runner seit T14.11 nach der ersten Antwort über die Modelle des Orchestrators stellt; der Test zählt sie jetzt auch als Kosten des PCs.

## Phase 11: Release

- [x] **T11.1 ⛳ Sicherheits-Review von `pi2web/`**
  - **Umfang:** alle Punkte S1–S13 und W1–W4 aus REVIEW.md abhaken, Umgehungsversuche live wiederholen, `npm audit`. Dazu Remote (Phase 12) nach `pi2web/docs/threat-model-remote.md`.
  - **Ergebnis:** `pi2web/docs/threat-model.md`.
  - ⛳ Dem Nutzer berichten.
  - **Ergebnis:** Review abgeschlossen; S1–S9, S11–S13, W1, W2 erfüllt, W3 gekennzeichnet, W4 und S10 offen zur Entscheidung.
    - `pi2web/docs/threat-model.md`: je Befund Regel, Umsetzung, Nachweis, Status; Restrisiken. REVIEW.md liegt nicht im Repo, die Zuordnung folgt PLAN §4 und den Code-Kommentaren.
    - Live gegen das ganze Programm (`node src/main.ts` im eigenen Prozess, über TCP), in `npm run test:slow`:
      - `e2e/security.test.ts`: kein Start ohne sichere Anmeldung oder mit lesbarem Zustandsordner; Token-Standard; Anmeldung über seltsame Pfade, falsche Cookies, falsches Basic, Drosselung; Host, CSRF, Content-Type; CSP der Seite und der API, HTML/SVG-Auslieferung; Dateien außerhalb, über Links, `..`, kodierte Schrägstriche; Git-Repo mit `core.fsmonitor`, Filter und `diff.external`; kurze Fehler; Push-Endpunkte; öffentlicher Listener; Cookie-Attribute und `rotate-secrets`; pi im Kindprozess ohne Server-Geheimnisse;
      - `e2e/security-remote.test.ts`: Remote-Adressen, Kopplungs-Listener (nur mit Einladung, fünf falsche Codes, Einmaligkeit, Prüfcode), TLS-Handshake (ohne Zertifikat, fremde CA, abgelaufen, unbekanntes Gerät, Listener-Zertifikat, TLS 1.2, gesperrt), Rahmen eines gekoppelten Geräts (zu groß, fremde Version, fremdes Feld), Audit, Dateirechte, keine Geheimnisse in der Ausgabe;
      - gemeinsame Helfer in `e2e/security/support.ts`.
    - `threat-model-remote.md` §8: alle Punkte abgehakt, mit Nachweis.
    - Gefunden und behoben:
      - Mit dem Remote-Modul ergab `GET /api/files/<dir>%2f..%2f<x>` 500 statt 403 (`modules/remote/src/workspace-routes.ts`, Test in `remote.test.ts`);
      - W3: Der `vm`-Kontext des JavaScript-Code-Nodes ist keine Grenze (Test zeigt den Weg zu `fs`); beide JavaScript-Felder tragen jetzt den Hinweis wie Python (`nodes/code.ts`, Test in `code-actions.test.mjs`);
      - der Runner lief auch als root, seine Wartungsskripte überspringen dann ihre root-Prüfung: `pair` und `start` verweigern root ohne `P2W_RUNNER_ALLOW_ROOT=1` (`packages/runner/src/cli.ts`, Test in `runner.test.ts`);
      - S8 ohne Test: `tools/exact-versions.test.ts` prüft exakte Versionen in jeder `package.json`;
      - `npm audit`: `typescript-eslint` 8.74.0 und `minimatch` 11.0.10 (dev), die hohen und mittleren Befunde sind weg; übrig 5 niedrige aus KaTeX (T11.1/5);
      - nebenbei: `packages/server/src/debug.test.ts` las den Zustand, bevor das `agent_start` des Fake-pi ankam (unter Last rot); der Test wartet jetzt darauf.
    - Sicherheitsentscheidungen: PLAN §8 E53.
    - Ergebnisse:
      - `npm test` in `pi2web/` mit 1 244 Tests (1 242 bestanden, 2 übersprungen, 0 fehlgeschlagen);
      - `test:slow` grün (20 bestanden, davon 4 neu; der Remote-E2E-Test lief mit);
      - Web-Tests grün (1 956);
      - Typecheck, Lint und LOC-Budget grün. Die Wurzel ist unverändert (nur `docs/rewrite`).
    - **Abweichungen, offen zur Bestätigung:** T11.1/1–7 in [ABWEICHUNGEN.md](ABWEICHUNGEN.md). Zur Entscheidung: S10 (Inhalt fehlt), W3 (eigener Prozess statt Kennzeichnung?), KaTeX-Major-Update.

- [x] **T11.1a Gesamt-Review vor der Paketierung** (auf Wunsch des Nutzers, 2026-12-05)
  - **Umfang:** der ganze Code in `pi2web/` auf Sicherheit, UI-Design, UX, Barrierefreiheit, Sprache, Build und Doku; gegenprüfen und korrigieren.
  - **Ergebnis:** [REVIEW-GESAMT.md](REVIEW-GESAMT.md): zehn Befunde behoben (u. a. offene Weiterleitung nach dem Token-Login, fehlender Tastaturfokus an 11 Feldern, Status-Farben unter WCAG-Kontrast im hellen Theme, unübersetzte Texte, Build-Warnung, veraltete README), fünf offen zur Entscheidung (dort am Ende). Bedrohungsmodell ergänzt (`pi2web/docs/threat-model.md`).
  - Typecheck, Lint, LOC-Budget, `npm test` (1 230, 136 ohne `pi`/`bwrap` übersprungen) und Web-Tests (1 956) grün; `npm run build` ohne Warnung; `test:slow` nicht gelaufen (kein `pi` in der Umgebung). Keine Abweichung vom Plan.

- [x] **T11.1b Zielarchitektur Controller/Service/Model/View** (auf Wunsch des Nutzers, 2026-12-05)
  - **Umfang:** eine Schichtung für Server und Web festlegen, die man am Ordner erkennt, und sie automatisch prüfen.
  - **Ergebnis:** `pi2web/docs/architecture.md` (Schichten, Ordner, Regeln, Benennung); `pi2web/tools/architecture.ts` prüft in `npm test` sechs Regeln (Modul-Layout, HTTP nur im Controller, keine Datei-/Prozess-I/O im Controller, nur abwärts, keine Modul-zu-Modul-Importe, `fetch` im Web nur in `lib/api`). Altbestand in `tools/architecture-baseline.json`, der nur schrumpfen darf (`--update`).

- [x] **T11.1c Server-Module geschichtet**
  - **Umfang:** alle elf Module in `controllers/`, `services/`, `models/`, `views/`; Controller dünn, Fachlogik in Services, Fehler als `ServiceError` statt HTTP-Status im Service.
  - **Ergebnis:** [REVIEW-ARCHITEKTUR.md](REVIEW-ARCHITEKTUR.md). Baseline von 189 Dateien (360 Verstöße) auf 32 Dateien, nur noch die 140 direkten `fetch`-Aufrufe der Web-UI (T11.1d). Ein Commit je Modul. Antworten, Status und Texte der Routen unverändert; ein dabei gefundener Fehler behoben (siehe Bericht). Keine Abweichung vom Plan.

- [x] **T11.1d Web-UI geschichtet**
  - **Ziel:** Die Web-App folgt der Tabelle in `pi2web/docs/architecture.md` (View `components/`, Controller `hooks/`, Service `lib/api/`, Model übriges `lib/`); die Architektur-Baseline ist danach leer.
  - **Schritte** (je ein Commit, nach jedem Schritt Typecheck, Lint, `npm test`, `npm run test:web`, Baseline mit `--update` senken):
    1. **`lib/api/` anlegen:** ein gemeinsamer Helfer (`request<T>()`: JSON, Fehler als `Error` mit der Meldung der Route, `AbortSignal`) und je API-Bereich eine Datei (`sessions`, `agent`, `files`, `git`, `models`, `settings`, `mcp`, `skills`, `plugins`, `subagents`, `remote`, `notify`, `terminal`). `lib/workflows/client/api.ts` bleibt der Service des Editors.
    2. **Aufrufe umziehen**, die meisten zuerst: `useAgentSession.ts` (17), `SessionSidebar.tsx` (13), `ModelsConfig.tsx` (11), `FileViewer.tsx` (9), `SkillsConfig.tsx`, `SettingsPanel.tsx`, `AgentsConfig.tsx` (je 8), dann der Rest (zusammen 140 in 41 Dateien). `EventSource`-Streams ebenfalls in `lib/api/`.
    3. **Große Dateien teilen** (über 2 000 Zeilen, Stand 2026-12-05): `ChatInput.tsx` (3 708), `useAgentSession.ts` (3 635), `SessionSidebar.tsx` (3 609), `AppShell.tsx` (3 042), `ModelsConfig.tsx` (2 730), `MessageView.tsx` (2 447), `FileViewer.tsx` (2 352). Je Datei: Zustand und Ablauf in Hooks, reine Logik nach `lib/`, Darstellung in Teilkomponenten. Kein Umbau des Verhaltens; die Browser-Tests aus Pi Web sind das Netz.
    4. **`lib/` ordnen:** 152 Dateien flach; nach Bereich in Unterordner (wie schon `lib/i18n`, `lib/workflows`), Modelle ohne React und ohne `fetch`.
  - **Abnahme:** `tools/architecture-baseline.json` ohne `web-fetch`-Einträge; keine Datei der Web-App über dem Zeilenbudget, die vorher darunter lag, und die sieben großen unter 1 000 Zeilen; Web-Tests und E2E grün.
  - **Vorher klären:** ob die Datei-Aufteilung (Schritt 3) vor T11.2 nötig ist oder nach der Umstellung (T11.4) folgen darf. Schritte 1 und 2 sind mechanisch und risikoarm.
  - **Ergebnis:** Abnahme erfüllt.
    - Schritte 1 und 2: `lib/api/` ist die Service-Schicht. Die Architektur-Baseline ist leer (`{}`), keine `web-fetch`-Einträge mehr. Neu geprüft werden: keine relativen Importe zwischen Web-Ordnern, keine weiterleitenden Re-Exporte, Hooks importieren keine Komponenten. ESLint läuft auch über `packages/web`.
    - Schritt 3: Alle sieben großen Dateien sind geteilt, in Hooks (`hooks/<bereich>/`), Modelle (`lib/<bereich>/`) und Teilansichten (`components/<bereich>/`):
      - `ChatInput.tsx` 226 Zeilen, `useAgentSession.ts` 252, `SessionSidebar.tsx` 370, `AppShell.tsx` 383, `ModelsConfig.tsx` 284, `MessageView.tsx` 103, `FileViewer.tsx` 61;
      - dazu weitere über dem Budget (ChatWindow, FileExplorer, SessionTree, WorkflowEditor, Skills, Plugins, Agents, MCP, Debug-Panel und andere), auch die großen Dateien in `packages/workflows`, `packages/workflow-sdk` und `packages/shared`;
      - `tools/loc-baseline.json` ist leer: keine Datei über 400 Zeilen.
    - Schritt 4: `lib/` ist nach Bereichen in 24 Unterordner geordnet (`agent-session`, `chat-input`, `transcript`, `tools`, `markdown`, `files`, `sessions`, `session-sidebar`, `navigation`, `layout`, `settings` …), siehe `pi2web/docs/architecture.md`. Oben bleiben nur die gemeinsamen Formen (`types`, `pi-types`, `pi-sdk-types`, `api-types`) und `errors`, `delay`, `random-id`, `versions`. Die Tests, die nur `@pi2web/shared` prüfen, liegen jetzt dort und laufen in `npm test` mit.
    - Gewollte kleine Verhaltensänderungen beim Teilen:
      - Die Zitat-Auswahl wird synchron gelesen und zwischen Tabs abgeglichen.
      - Die Kopier-Rückmeldung gilt je Knopf, 1,5 s.
      - Das Verlaufsmenü hat einen eigenen Klick-außerhalb-Listener.
      - Sprache, Sidebar-Faltungen und das Tab-Gedächtnis werden im ersten Rendern gelesen, nicht nach dem Mount (SSR-Rest aus Pi Web): kein kurzes Englisch, kein zweites Rendern.
      - Bei einigen Effekten hat sich die Reihenfolge leicht verschoben.
    - Gefunden und behoben:
      - Ein Webhook-Knoten über einfaches HTTP scheiterte an `crypto.randomUUID`. Jetzt `randomId()` mit Ausweichweg über `getRandomValues`, an allen Stellen.
      - Der E2E-Test „a `!` command runs and shows its output“ war falsch grün: „42“ stand nur im eingebetteten `<style>` der AppShell. Er klappt die Karte jetzt auf und prüft ihre Ausgabe.
    - Ergebnisse:
      - Typecheck, Lint, LOC-Budget und Architekturprüfung grün;
      - `npm test`: 1 406 Tests, 1 398 bestanden, 8 übersprungen;
      - Web-Tests: 1 903 grün.

- [x] **T11.1e Zweiter Durchgang über die Server-Dienste** (auf Wunsch des Nutzers, 2026-12-06)
  - **Ziel:** Vor der Veröffentlichung alle Server-Module und -Pakete noch einmal lesen: toter Code, Doppeltes, veraltete Kommentare, Fehler.
  - **Ergebnis:** Siehe [REVIEW-ARCHITEKTUR.md](REVIEW-ARCHITEKTUR.md), Abschnitt „Zweiter Durchgang über die Server-Dienste“. Ein Commit je Bereich; Antworten, Status und Texte der Routen unverändert.
    - Gefunden und behoben: Der Pi Session Trigger feuerte nicht für Sitzungen, die der Server führt, und ohne „Include sessions of the pi CLI“ gar nicht.
    - Gewollte kleine Änderung: `PI_OFFLINE` gilt jetzt überall nur bei `1`, `true` oder `yes`.
    - Offen zur Entscheidung: Aufgaben- und Plan-Marken in etwa 180 Kommentaren (Verweise auf `docs/rewrite/`).
    - Ergebnisse: Typecheck, Lint, LOC-Budget und Architekturprüfung grün; `npm test` 1 406 Tests, 1 398 bestanden, 8 übersprungen; Web-Tests 1 903 grün.

- [ ] **T11.2 Doku und Paketierung**
  - **Doku:** README mit Positionierung und Vergleich, Installation, Konfiguration, Docker (fail closed), Bedrohungsmodell.
  - **Paket:** npm-Paket `pi2web`, Docker-Image, `CHANGELOG.md`.
  - **Abnahme:** `npx <paket>` startet auf einer frischen Maschine mit System-pi.

- [ ] **T11.3 CI und Qualität**
  - **Umfang:** E2E in der CI, Zeilenbudget-Prüfung pro Modul, Release-Workflow (Tag → npm und GHCR), Issue- und PR-Templates.
  - **Abnahme:** Ein Test-Release in die CI läuft durch.

- [ ] **T11.4 ⛳ Umstellung**
  - **Ziel:** `pi2web/` wird das Projekt.
  - **Schritte:**
    - Vorher: [ABWEICHUNGEN.md](ABWEICHUNGEN.md) mit dem Nutzer durchgehen; jede offene Abweichung wird bestätigt, geändert oder zurückgenommen.
    - Den alten Code der Wurzel entfernen (`app/`, `components/`, `hooks/`, `lib/`, `bin/`, `demo/`, `e2e/`, Next-Konfiguration, alte Workflows).
    - Den Inhalt von `pi2web/` per `git mv` in die Wurzel verschieben, damit die Historie erhalten bleibt.
    - CI, README, LICENSE und `docs/rewrite/` anpassen; das letzte Release des alten Stands taggen.
  - ⛳ Erst nach Freigabe durch den Nutzer.
  - **Abnahme:** Die Wurzel enthält nur noch das neue Projekt, und alle Checks sind grün.

---

## Offene Punkte aus dem alten Code (nicht übernehmen, nur prüfen)

- B1–B3 (nicht hermetische Tests): Beim Übernehmen der Tests in T2.3, T6.1 und T9.1 hermetisch machen (Umgebungsvariablen leeren, nicht als root voraussetzen).
- B10 (Reload-Schleife im Next-Dev-Server): entfällt mit Vite.
