# Gesamt-Review von `pi2web/` vor der Paketierung

Stand 2026-12-05, nach T11.1 und vor T11.2. Umfang: der ganze Code in `pi2web/`
(Server, Module, Pakete, Web-UI, Doku) auf Sicherheit, UI-Design, UX,
Barrierefreiheit, Sprache und Build. Die Sicherheitsbefunde S1–S13 und W1–W4
hat T11.1 abgehakt; dieses Review sucht darüber hinaus.

## Vorgehen

- Ausgangslage gemessen: Typecheck, Lint, Zeilenbudget grün; `npm test`
  1 228 Tests, 0 Fehler (138 übersprungen, weil hier weder `pi` noch `bwrap`
  installiert sind); `npm audit` nur die bekannten 5 niedrigen (KaTeX).
- Server-Kern gelesen: `app.ts`, `auth.ts`, `request-guard.ts`, `headers.ts`,
  `static.ts`, `config.ts`, `secrets.ts`, `child-env.ts`, `sse.ts`,
  `processes.ts`, `public-app.ts`, `src/main.ts`; live gegen den laufenden
  Server geprüft (Weiterleitungen, Herunterfahren mit offenem SSE-Stream).
- Alle Routen nach Mustern durchsucht: Body und Query ohne Zod, `String(error)`
  in Antworten, Shell-Aufrufe; öffentliche Workflow-Routen auf Größen- und
  Ratenlimits; Code-Node auf die Umgebung, die er sieht.
- Web-UI mit dem TypeScript-Parser durchsucht: Bilder ohne `alt`, Buttons ohne
  Namen, Felder ohne Namen, hart kodierte Texte und Farben; Kontraste
  gemessen; Ergebnis im Browser (Playwright) nachgeprüft.
- README und Bedrohungsmodell gegen den Code gelesen.

## Behoben

| # | Bereich | Befund | Korrektur | Nachweis |
| --- | --- | --- | --- | --- |
| 1 | Sicherheit | Offene Weiterleitung nach dem Token-Login: `GET //evil.example/?token=<gültig>` leitete nach `//evil.example/` weiter. | Die Weiterleitung behält genau einen führenden Schrägstrich (`packages/server/src/app.ts`). | Test in `app.test.ts` (ohne Fix rot); live geprüft. |
| 2 | Sicherheit/Konsistenz | Die Remote-Route `POST /api/cwd/validate` las jeden Body, ohne JSON-Content-Type. | Neuer Helfer `requireJsonBody()` (auch von `readJson` benutzt); die Route antwortet 415 wie alle anderen. | Test in `modules/remote/src/remote.test.ts` (ohne Fix rot). |
| 3 | Barrierefreiheit (WCAG 2.4.7) | 11 Eingabefelder (Modelle, Agents, Ordnerwahl, Skills-Suche, Dialoge, Dateibaum) setzen inline `outline: none`; die globale Fokusregel (`:where`, Spezifität 0) verliert gegen Inline-Stile: kein sichtbarer Tastaturfokus. | Eine Regel in `app/design/base.css` gibt diesen Feldern den Fokusring zurück (nach innen, damit kein Container ihn abschneidet); der Composer behält seinen eigenen Fokus. | Im Browser: Fokusring 2 px sichtbar, Composer unverändert. |
| 4 | Design/Kontrast (WCAG 1.4.3) | Fehler-, Erfolgs- und Warnfarben waren hart kodiert (`#f87171`, `#4ade80`, `#d97706` …, 88 Stellen in 18 Komponenten, 52 in 4 Stylesheets). Im hellen Theme lag z. B. `#4ade80` bei 1,66:1, `#f87171` bei 2,63:1 (nötig 4,5:1). Die Design-Tokens `--danger`, `--success`, `--warning` gab es schon. | Alle auf die Tokens umgestellt, farbige Flächen mit `--danger-contrast`/`--success-contrast`; SVG-Striche auf `currentColor`. | Tokens: hell 4,7–5,2:1, dunkel 6,3–7,9:1; im Browser: Login-Fehler `rgb(194, 54, 47)`. |
| 5 | Sprache | Sichtbare Texte ohne Übersetzung: „empty“ (Dateibaum), „Error:“ (Provider-Fehler), „API Key“, „OpenAI / Anthropic compatible“, „— Default / none —“. | Neue Schlüssel in allen vier Sprachen (`files.emptyFolder`, `chat.providerError`, `i18n.apiKeys`, `i18n.compatibleEndpoint`). | `lib/i18n/keys.test.mjs`, `registry.test.mjs`. |
| 6 | Code-Qualität | 54 chinesische Kommentarzeilen aus Pi Web (i18n, Toast), einer davon nannte noch „Pi Web“. | Ins Englische übersetzt. | Suche: 0 verbleibend. |
| 7 | Build | Vite warnte: `lib/tool-presets` wird in `useAgentSession.ts` zugleich statisch und dynamisch importiert (der dynamische Import wirkt nicht). | Statischer Import. | `npm run build` ohne Warnung. |
| 8 | Code-Qualität | 130 Dateien trugen noch die Next.js-Direktive `"use client"`, die in der Vite-App nichts bedeutet. | Entfernt. | Build und Tests. |
| 9 | Doku | README: „not usable yet“, Tool-Freigabe und Workflows als „(planned)“, obwohl fertig; sieben Umgebungsvariablen fehlten. | Status „pre-release“, Funktionen korrekt beschrieben, Variablen ergänzt. | Gegen den Code gelesen. |
| 10 | Doku | Bedrohungsmodell: zwei bekannte Eigenschaften fehlten unter den Restrisiken. | Ergänzt: Logout widerruft kopierte Cookies nicht (bis 30 Tage, `rotate-secrets` beendet alle); die gemeinsame Login-Drosselung kann den Betreiber bis zu einer Minute warten lassen. | `pi2web/docs/threat-model.md`. |

Nach den Korrekturen: Typecheck, Lint und LOC-Budget grün; `npm test` 1 230
Tests, 0 Fehler (136 übersprungen, siehe unten); Web-Tests 1 956, 0 Fehler
(zwei Tests, die die alten Farbwerte und den Text „empty“ festschrieben, prüfen
jetzt die Tokens und den übersetzten Text); `npm run build` ohne Warnung.
`npm run test:slow` lief hier nicht (braucht `pi`).

## Geprüft, ohne Befund

- Auth: Token und Passwort zeitkonstant über SHA-256-Digests verglichen;
  Cookie `HttpOnly`, `SameSite=Lax`, signiert und an das Credential gebunden;
  Basic nur auf der API und gedrosselt.
- Request-Guard (Host gegen DNS-Rebinding, Origin und Fetch-Metadata gegen
  CSRF), CSP für Seite und API, statische Auslieferung gegen `..`, kodierte
  Trenner und Symlinks.
- Öffentlicher Listener: ohne Cookies, mit Body-Limit, Ratenlimit und Auth je
  Node; eigene CSP.
- pi-Kindprozesse ohne `P2W_*`; Code-Node: Worker mit leerer Umgebung, Python
  mit Minimal-Umgebung.
- Herunterfahren mit offenem SSE-Stream: Der Server endet nach 2 s.
- Login-`next`: im Client gegen fremde Origins geprüft (`safeLoginDestination`).
- Web-UI: alle `<img>` mit `alt`, alle Buttons mit Namen; `dangerouslySetInnerHTML`
  nur für escaptes ANSI und Mermaid mit `securityLevel: "strict"`.

## Offen, zur Entscheidung

- **Felder nur mit Platzhalter als Namen** (Barrierefreiheit): die
  Hilfskomponenten `TextInput`, `SecretTextInput`, `NumInput`, `Select` in
  `ModelsConfig.tsx`, die Skills-Suche und der Eingabedialog in
  `ChatWindow.tsx`. Der sichtbare Feldname steht daneben, ist aber nicht per
  `<label>`/`aria-labelledby` verknüpft. Behebung: die Hilfskomponenten bekommen
  einen Namen durchgereicht; betrifft viele Aufrufe in einer übernommenen Datei.
- **Farbige Tönungen** (`rgba(239,68,68,0.07)` u. ä. als Hintergrund/Rahmen)
  und die kategorialen Paletten (Thinking-Stufen, Git-Status Blau/Gold) sind
  noch fest; sie tragen keinen Text, daher kein Kontrastfehler.
- **Toter Code:** `unprotectedHost()`/`P2W_ALLOW_UNPROTECTED_ACTIVATION` in
  `packages/workflows/src/triggers/manager.ts` greifen nur bei `P2W_AUTH=none`
  auf einer Netzadresse, die `config.ts` beim Start verweigert. Entfernen oder
  als Absicherung behalten?
- **Bundle-Größe:** der Haupt-Chunk ist 1,35 MB (376 kB gzip). Kein Fehler,
  aber Kandidat für weiteres Code-Splitting (Einstellungen, Datei-Viewer).
- **Tests mit echtem `pi` und `bwrap`:** 136 Tests übersprangen hier; vor dem
  Release auf einer Maschine mit beiden laufen lassen (`npm run check`).
- Bekannt aus T11.1: S10, W3, W4, KaTeX-Major-Update.
