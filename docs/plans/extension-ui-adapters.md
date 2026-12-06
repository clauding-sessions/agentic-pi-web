# Plan: Eigene Oberflächen fremder Extensions (`ctx.ui.custom`)

Status: **Entwurf** (2026-12-06) · T14.15 · Bezug: ABWEICHUNGEN T1.6/1, DURCHSICHT „T1.6/1 (neue Funktion)“, Vorschlag an pi [`pi2web/docs/proposals/rpc-custom-ui.md`](../../pi2web/docs/proposals/rpc-custom-ui.md)

Keine Umsetzung in diesem Schritt. Der Entwurf beschreibt, was gebaut würde, und endet mit offenen Fragen und Tasks.

---

## 1. Ausgangslage

Geprüft an pi 1.8.0 (`dist/modes/rpc/rpc-mode.js`, `dist/core/extensions/runner.js`):

- Im RPC-Modus gibt `ctx.ui.custom(factory, options)` sofort `undefined` zurück. Der Client erfährt davon nichts, es gibt kein `extension_ui_request`.
- Jeder Aufruf läuft aber durch `withUIPrompt("custom", …)` des Extension-Runners. Der sendet den Extensions die dokumentierten Ereignisse `ui_prompt_start` (`kind: "custom"`, ohne Titel) und gleich danach `ui_prompt_end`.
- Alle Extensions einer Session sehen dasselbe `ctx.ui`-Objekt. Es zu verändern wäre der „Hack“, den die Durchsicht ausschließt.
- Werkzeuge und Befehle tragen `sourceInfo` (`path`, `source`, `scope`, `origin`; `getAllTools()`, `getCommands()`). Darüber findet die Bridge heraus, zu welcher Extension ein Werkzeug oder ein Befehl gehört. Extension-Befehle laufen vor dem `input`-Ereignis; welcher Befehl läuft, weiß der Server, der ihn geschickt hat.
- Pi2Web startet pi schon heute mit einer eigenen Extension-Liste (`--no-extensions`, `-e <pfad>`, `-e builtin:…`), für Subagents mit `extensions:` (`subagentLaunch` in `packages/shared/src/subagent.ts`, Pfade über `DefaultPackageManager` in `packages/bridge/src/resources.ts`).

Für den Nutzer heißt das heute: Ein Befehl einer Extension mit eigener Oberfläche (Auswahl-Listen, mehrstufige Formulare, Fortschrittsansichten) tut in Pi2Web stillschweigend nichts. Fällt die Extension bei `ctx.mode !== "tui"` auf Dialoge zurück, funktioniert sie; sonst bleibt sie stumm.

## 2. Ziel und Grundsätze

1. **Der Nutzer erfährt es.** Will eine Extension eine eigene Oberfläche zeigen, steht im Chat eine Meldung, welche Extension es war und dass Pi2Web diese Oberfläche nicht darstellen kann.
2. **Anpassen statt nachbauen.** Die Meldung bietet an, die Extension für Pi2Web anzupassen. pi schreibt dafür eine kleine **Adapter-Extension**, ähnlich wie „Build with pi“ für Workflows. Der Nutzer prüft den Vorschlag und nimmt ihn an.
3. **Die Extension-API bleibt unverändert** (AGENTS.md, Grundsatz „Extension compatibility“). Kein Pi2Web-eigenes Feld in `ctx.ui.*` und kein neues `extension_ui_request`. Der Adapter ist eine gewöhnliche pi-Extension und nutzt nur, was RPC kann: `select`, `confirm`, `input`, `editor`, `notify`, Widgets, Status.
4. **Die CLI bleibt, wie sie ist.** Der Adapter wird nur in Sessions geladen, die Pi2Web startet. Im TUI (`ctx.mode === "tui"`) reicht er jeden Aufruf unverändert an die echte Oberfläche weiter.
5. **Nichts Ungeprüftes läuft.** Der Adapter ist Code, den ein Modell geschrieben hat. Er läuft wie jede Extension außerhalb der Sandbox (T8.1). Erst nach Annahme durch den Nutzer wird er geladen, und nur solange die Extension unverändert ist.

## 3. Erkennen (Bridge)

Die Bridge (`packages/bridge`) hört auf `ui_prompt_start` mit `kind: "custom"`, eine dokumentierte API, die pi ab 1.8.0 hat (Mindestversion).

- **Zuordnung:** Was gerade läuft, führen Bridge und Server zusammen mit.
  - Werkzeug: Die Bridge verfolgt `tool_execution_start`/`_end`; Name → `sourceInfo` aus `getAllTools()`.
  - Befehl: Extension-Befehle führt pi aus, bevor das `input`-Ereignis kommt (`AgentSession.prompt` → `_tryExecuteExtensionCommand`); die Bridge sieht sie dort nicht. Der Server kennt sie aber: Er hat den Prompt `/name …` selbst über RPC geschickt, und bis zu dessen Antwort läuft der Befehl. Die Bridge nennt auf Anfrage die Quelle eines Befehls (`getCommands()` → `sourceInfo`).
  - Läuft weder ein Werkzeug noch ein Befehl (etwa in `session_start`), lautet die Zuordnung „eine Extension“ ohne Namen; dann wird keine Anpassung angeboten, nur gemeldet.
- **Meldung an den Server:** eine Benachrichtigung über den vorhandenen Bridge-Kanal, z. B. `extension.customUi { tool?: { name, source, path, scope } }`. Der Server prüft sie mit Zod und ergänzt den laufenden Befehl. Pfade gehen nicht an den Browser, nur der Anzeigename und `source`.
- **Drosselung:** je Session und Extension einmal pro Lauf. „Nicht mehr fragen“ gilt je Extension (`source`), gespeichert im Zustandsordner.
- **Remote-Sessions:** Die Bridge auf dem PC meldet dasselbe. Angezeigt wird es wie lokal; eine Anpassung wird dort zunächst nicht angeboten (siehe §8, Frage 4).

## 4. Meldung in der Oberfläche

Ein Hinweis im Verlauf, über die vorhandenen Transcript-Hinweise (`TranscriptNotices`), nicht als Dialog, der den Lauf blockiert. Er nennt den Namen der Extension und den Auslöser und hat drei Aktionen:

- **Für Pi2Web anpassen:** öffnet die Anpassung (§5).
- **Ignorieren:** schließt den Hinweis.
- **Nicht mehr anzeigen:** für diese Extension.

Gibt es für die Extension schon einen angenommenen Adapter, der nicht mehr passt (§6), steht dort stattdessen „Anpassung neu erstellen“.

## 5. Anpassen: „Build with pi“ für Extensions

### Form des Adapters

Den gemeinsamen Teil liefert Pi2Web als festen Baustein (`@pi2web/bridge/ui-adapter`), erzeugt wird nur die Zuordnung. Der Adapter ist eine pi-Extension, die die Original-Extension lädt und ihr eine `pi`-API reicht, in der genau `ctx.ui.custom` ersetzt ist:

```ts
// <state>/ui-adapters/<id>/index.ts (erzeugt, vom Nutzer angenommen)
import original from "/home/me/.pi/agent/npm/node_modules/pi-color-picker/index.ts";
import { withCustomUi } from "@pi2web/bridge/ui-adapter";
import { customUi } from "./custom-ui.ts"; // das Erzeugte

export default withCustomUi(original, customUi);
```

```ts
// custom-ui.ts: was die Oberfläche der Extension erfragt, als Dialoge
export const customUi = {
  // Schlüssel: Befehl oder Werkzeug, aus dem custom() aufgerufen wurde
  "command:/color": async (ui) => {
    const color = await ui.select("Pick a color", ["red", "green", "blue"]);
    return color; // der Wert, den die Komponente mit done() geliefert hätte
  },
};
```

`withCustomUi` reicht alle Registrierungen durch. Bei Handlern, Befehlen und Werkzeugen ersetzt es den `ctx` durch einen, dessen `ui.custom` im RPC-Modus die passende Funktion aufruft. Kennt es den Aufruf nicht oder läuft pi im TUI, ruft es das echte `custom()` auf. Die Original-Extension bleibt unverändert auf der Platte.

### Ablauf

1. **Builder-Session** wie beim Workflow-Builder (`modules/workflows/src/services/builder-sessions.ts`): eine eigene pi-Session mit festen Werkzeugen.
   - Lesen: die Quelltexte der Extension (nur lesend, ihr Ordner), pi's Doku zu `ctx.ui` und RPC (aus dem installierten pi).
   - Schreiben: nur `custom-ui.ts` im Entwurfsordner des Adapters.
   - Kein bash, kein Netz.
2. **Vorschlag:** pi legt `custom-ui.ts` als Vorschlag ab. Die Oberfläche zeigt ihn als Diff mit kurzer Erklärung pro Eintrag (welcher Befehl, welche Dialoge).
3. **Probelauf:** Auf Wunsch startet der Server eine Wegwerf-Session (`--no-session`) mit dem Adapter und löst den Befehl aus. Die Dialoge erscheinen im Probe-Fenster, und der Nutzer sieht, ob sie das Richtige erfragen. Ein Werkzeug als Auslöser lässt sich nicht ohne Modell aufrufen; dann entfällt der Probelauf.
4. **Annehmen:** Der Adapter wird nach `<state>/ui-adapters/<id>/` geschrieben und in `ui-adapters.json` eingetragen (§6). Ablehnen verwirft den Entwurf.

## 6. Laden

- `ui-adapters.json` hält je Adapter: `id`, die Extension (`source`, `scope`, Einstiegsdatei), den **SHA-256 der Einstiegsdatei und die Paketversion** zur Zeit der Annahme, angenommen am, an/aus.
- Startet Pi2Web eine Session in einem Ordner, in dem eine Extension mit Adapter geladen würde, startet es pi mit eigener Liste: `--no-extensions`, alle aufgelösten Extensions per `-e`, die Original-Extension ersetzt durch ihren Adapter, die eingebauten (`builtin:mcp`, `builtin:tool-search`, `builtin:codemode`) wie in `subagentLaunch` nach den Einstellungen des Nutzers. Ohne Adapter bleibt der Start, wie er ist.
- **Passt nicht mehr:** Ändern sich Hash oder Version der Extension, wird der Adapter nicht geladen; die Extension läuft wie ohne ihn, und die Meldung aus §4 bietet „Anpassung neu erstellen“ an.
- Settings › Plugins zeigt bei einer Extension „angepasst für Pi2Web“ mit Aus/An und Löschen.
- Subagents, Seiten-Chats und Workflow-Agenten bekommen den Adapter, wenn sie die Extension laden; ihre eigenen Listen (`extensions:`) ersetzen das Original ebenso.

## 7. Sicherheit

| Thema | Regel |
| --- | --- |
| Erzeugter Code | Er läuft erst nach Annahme durch den Nutzer und nach seiner Prüfung des Diffs. Der feste Baustein `withCustomUi` stammt aus Pi2Web; erzeugt wird nur `custom-ui.ts`. Die Builder-Session kann nichts ausführen und nur in den Entwurfsordner schreiben. |
| Prompt-Injection über den Quelltext der Extension | Die Builder-Session hat keine Werkzeuge, die etwas bewirken. Der Vorschlag ist Text, den der Nutzer sieht. Der Probelauf führt aus, was der Nutzer ohnehin geladen hat, und nur auf seinen Klick. |
| Geänderte Extension | Hash und Version gebunden (§6); ein Adapter läuft nie gegen Code, den der Nutzer nicht mit ihm gesehen hat. |
| Projekt-Extensions | Nur in vertrauten Projekten (Projektvertrauen wie bei MCP); der Adapter liegt im Zustandsordner, nicht im Projekt, damit ihn kein Repository mitbringt. |
| Remote-PCs | Kein Adapter-Code geht an einen PC (siehe Frage 4). |

## 8. Offene Fragen

1. **Speicherort:** Adapter global im Zustandsordner (Vorschlag) oder auch pro Projekt?
2. **Probelauf:** reicht der Probelauf für Befehle, oder soll er auch Werkzeuge mit einem Modell auslösen (kostet Tokens)?
3. **Ohne Zuordnung:** Soll Pi2Web bei `custom()` aus Ereignis-Handlern (ohne Befehl oder Werkzeug) auch eine Anpassung anbieten? Dann müsste der Builder alle `custom()`-Aufrufe im Quelltext finden und der Schlüssel aus dem Handler kommen.
4. **Remote-PCs:** Adapter auf den PC übertragen (der Runner lädt sie wie eine Extension, nur mit Wartungsschalter, R13) oder dort nur melden?
5. **Teilen:** Sollen angenommene Adapter exportierbar sein (Datei), damit andere Pi2Web-Nutzer derselben Extension sie übernehmen können?

## 9. Verworfen

- **Generischer Host für TUI-Komponenten** (wie Pi Web: Komponente kopflos rendern, Zeilen als Text, Tasten weiterreichen). Dazu müsste die Bridge das gemeinsame `ctx.ui` anderer Extensions überschreiben; die Durchsicht schließt das als Hack aus. Bleibt der Weg über pi selbst (Vorschlag `rpc-custom-ui.md`). Übernimmt pi ihn, zeigt Pi2Web die Zeilen generisch, und Adapter bleiben für eine bessere Bedienung.
- **Adapter als Browser-Code** (React-Komponenten je Extension): Code aus einem Modell liefe in der Seite mit den Rechten des Nutzers, und die CSP müsste gelockert werden.
- **Die Original-Extension ändern:** Ein Update überschriebe die Änderung, und die CLI würde mitgeändert.

## 10. Tasks (Vorschlag)

| Task | Inhalt | Größe |
| --- | --- | --- |
| E1 | Bridge: `ui_prompt_start` `custom` erkennen, Werkzeug über `sourceInfo`; Server: laufenden Befehl ergänzen; Meldung (Zod), Drosselung | S–M |
| E2 | Hinweis im Verlauf mit Aktionen, „Nicht mehr anzeigen“ | S |
| E3 | `@pi2web/bridge/ui-adapter` (`withCustomUi`), Tests mit einer Beispiel-Extension in TUI- und RPC-Modus | M |
| E4 | Builder-Session für Adapter: Werkzeuge, Vorschlag, Diff-Ansicht, Annehmen/Ablehnen | M–L |
| E5 | Laden: `ui-adapters.json`, Hash/Version, Startliste mit ersetztem Original, Settings › Plugins | M |
| E6 | Probelauf für Befehle | S–M |
| E7 | Doku: Bedrohungsmodell, `api-contract.md`, PLAN-Entscheidung | S |
