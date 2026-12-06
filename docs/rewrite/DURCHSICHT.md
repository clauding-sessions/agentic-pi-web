# Durchsicht der offenen Abweichungen (2026-12-06)

Arbeitsstand der gemeinsamen Durchsicht vor T11.4. Jede offene Abweichung aus
[ABWEICHUNGEN.md](ABWEICHUNGEN.md) wurde gegen den Code und gegen pi 1.7.0 und
1.8.0 geprüft (Typen und Doku der installierten Pakete). Drei Klassen:

- **A – unnötig:** Die Begründung trägt nicht. Das geplante bzw. Pi-Web-Verhalten
  lässt sich ohne Sicherheitsnachteil umsetzen. Wird umgesetzt.
- **B – Entscheidung:** echte Abwägung, wird einzeln gefragt.
- **C – bleibt:** reine Notiz (Commits, Testaufbau), Folge einer schon
  getroffenen Entscheidung, bewusste Härtung oder Fehlerbehebung.

## Neu gefundene Fehler (nicht in der Liste)

1. **Runner gibt Geheimnisse über den Dateibaum heraus.** `packages/runner/src/workspace.ts:46`
   prüft nur gegen die erlaubten Ordner. Bei `--folder ~` liest der Orchestrator
   `~/.pi/agent/auth.json` und den Geräteschlüssel. Die Sandbox verbirgt diese Ordner,
   der Dateibaum nicht. Fix: Runner-, pi-Agent- und Installationsordner sperren, beim Koppeln warnen.
2. **Subagent mit `mcp: on` ohne Extensions hat kein MCP.** `packages/shared/src/subagent.ts:73`
   setzt `--no-extensions`, das schaltet auch `builtin:mcp` ab (pi `docs/cli.md:200`).
   Fix: `-e builtin:mcp -e builtin:tool-search` anhängen.
3. **IMAP- und Telegram-Trigger liefern Fremddaten**, zählen aber weder als öffentliche Quelle
   (T9.4/4) noch als unvertrauter Auslöser (T9.4/6): Agenten dahinter haben alle Werkzeuge, ohne Warnung.
4. **MCP-Auswahl im Agent-Node ist fail open** mit „alle Extension-Werkzeuge“ (T9.3/4).

## Klasse A – wird umgesetzt

| ID | Was | Aufwand |
| --- | --- | --- |
| T3.5/1, T6.1/1 | Anzeigenamen der Provider: Die Bridge liefert sie schon (`bridge/src/auth.ts:43`); `/api/models` und Settings › Models mischen sie ein | S |
| T4.3/2, T7.3/1 | Fork und Side-Chat kopieren nur den aktiven Zweig (Kopie nach pi's `createBranchedSession`-Logik, Vorbild `subagents/child-file.ts`) | M |
| T4.3/3 | `/clone` auf beliebigem Zweig: erst `navigateTree`, dann `clone` | S |
| T6.1/2 | Offene Sessions sehen models.json-Änderungen: Bridge `modelRegistry.refresh()` | S–M |
| T6.1/3 | Katalog-Refresh je Provider: `refresh({ providers: [id] })` | S |
| T6.1/4 | HTTP-Status im Modelltest über `after_provider_response` | S |
| T6.2/1 | Provider ohne Modelle über `getBuiltinProviders()` | S |
| T6.5/1 | `hostInactive` über `get_commands` (`/mcp` nicht von `builtin:mcp`) | S |
| T6.5/4 | zwei veraltete Kommentare (`PI_WEB_*`) | S |
| T6.6/3 | Warming-Hinweise live über `entry_appended` | S |
| T7.3/4 | Subagents: `input_files`, Code mode, `ext:`-Selektoren, `skills:`-Liste mit Vorladen, `max_turns`, `inherit_context` | M |
| T7.3/5 | Subagent-Bericht bei `turn_end` per `steer`, Rückfall Follow-up | M |
| T7.3/11 | `context_edit` im Ergebnistext | S |
| T7.4/5 | klare Meldung bei Extension-Modell in Chat only | S |
| T8.1/10 | „Durchsuchen“ für Sandbox-Ordner | S |
| T8.1/11 | Projekt-Vorgabe der Sandbox wendet der Server an (fail closed) | S |
| T9.1/2 | `apply_patch` in den geschriebenen Dateien | S–M |
| T9.2/2 | Restore-Route wieder da | S |
| T9.3/3 | Ressourcen-Snapshot: Codemode, Skills/Extensions nach Namen, `ext:` (mit T7.3/4) | M |
| T9.3/7 | Preise in `models_list` (RPC liefert `cost`, die Begründung ist falsch) | S |
| T9.3/10 | Agent-Integrationstests gegen echtes pi portieren | M |
| T9.4/7 | Warnung im Editor ohne öffentliche Adresse | S |
| T9.5/4 | Plugins nach Installieren/Entfernen neu laden | S |
| T9.5/5 | ein Markdown-Konverter statt zwei | S |
| T9.5/9, T9.6/2 | OAuth-Fehlercode (RFC-6749-Liste) anzeigen, kein Freitext | S |
| T10.1/10 | Debug: Fork und Clone unterscheiden | S |
| T10.1/11 | Debug-Historie vergisst keine laufenden Sessions | S |
| T11.1/2 | Remote-Bilder als Link auf Klick (CSP bleibt) | S |
| T11.1/5 | KaTeX 0.18.11 per Override (kein Mermaid-Major nötig) | S–M |
| T11.1/7 | Einladung über stdin statt Argument | S |
| T12.3/4 | Sandbox-Freigabeliste auf dem Runner (nur lokal setzbar) | S |
| T12.4/3 | Remote-Dateien schreiben (nach Fix 1), docx-Vorschau, @-Index | M |
| T12.4/5 | `get_tools`/`set_tools`/`set_sandbox` für Remote-Sessions | M |
| T12.4/6 | Remote: HTML-Export, Fork/Clone, `navigate_tree`, #-Verweise | M |
| T12.4/7 | Modellauswahl vor dem Start bei PCs mit eigenen Logins | S–M |
| T12.4/13 | Session-Suche über Remote-PCs | M |
| T12.5/1 | `remote_task` im Hintergrund | M |
| T12.6/9 | Anleitung Router, Tailscale/Headscale | S |
| T12.7/7 | Update wartet auf laufende Sessions, untätige blockieren nicht (widersprach E52) | S–M |

Textkorrekturen in ABWEICHUNGEN.md: T10.1/2, T10.1/6, T12.0/6, T12.1/4 (erledigt), T12.1/7,
T12.2/1 (erledigt), T9.2/8, T9.2/10 (keine Abweichung), T12.4/9 (Doku nennt noch QR-Code).

## Klasse B – wird einzeln entschieden

T4.3/1, T5.2/1, T6.2/2–5 (mit der Grundsatzfrage „Bridge nutzt pi's SDK-Exporte“), T6.3/1,
T6.3/2, T6.4/1, T6.5/2, T6.5/3, T6.5/6, T6.5/7, T6.6/1, T6.6/2, T7.3/4 (Worktree,
`extensions:`), T7.3/9, T7.4/1, T7.4/3, T8.1/1, T8.1/3, T8.1/8, T8.1/9, T9.2/1, T9.3/1,
T9.3/4, T9.3/6, T9.4/1, T9.4/4, T9.4/6, T9.5/3, T11.1/1, T11.1/3, T11.1/6 mit T12.6/3,
T12.4/2, T12.4/3 (Worktrees), T12.4/6 (Löschen), T12.5/5, T12.5/9, T12.7/3, T12.7/4, T12.8/1.

## Klasse C – bleibt so

T4.4/1, T5.4/1, T6.1/5, T6.4/2, T6.5/5, T7.2/1, T7.3/3, T7.3/6, T7.3/7, T7.3/8, T7.3/10,
T7.4/2, T7.4/4, T7.4/6, T7.4/7, T8.1/4, T9.1/1, T9.1/3–6, T9.1/9, T9.2/4–7, T9.2/9,
T9.3/2, T9.3/5, T9.3/8, T9.4/2, T9.4/3, T9.4/5, T9.4/8, T9.4/9, T9.5/1, T9.5/2,
T9.5/6–8, T9.5/11, T9.6/1–6, T10.1/1–9, T10.1/12, T10.2/1–4, T11.1/4, T12.0/2–6,
T12.1/2–7, T12.2/1–10, T12.3/1–3, T12.3/5–10, T12.4/1, T12.4/4, T12.4/8–12,
T12.5/2–4, T12.5/6–8, T12.5/10, T12.6/1–2, T12.6/4–12, T12.7/1–2, T12.7/5–12, T12.8/2–7.

## Entscheidungen

- **Grundsatz SDK-Exporte:** Die Bridge darf pi's SDK-Exporte nutzen, wo sie echte Lücken schließen: Login über `ModelRuntime` (T6.2/2–5), Resolver über `DefaultPackageManager` (T6.4/1, T6.5/7).
- **pi-Mindestversion 1.8.0:** `pi.appendUsage()` immer nutzen (T12.5/9, auch für Subagents).
- **T6.6/2:** Pi2Web wird nicht als npm-Paket veröffentlicht. Langfristig entkoppelt; Pi Web und andere Quellen werden nur als Inspiration genannt.
- **T11.1/1:** S10 entfällt (in threat-model.md als nicht zuordenbar vermerken).
- **Verteilung:** als Git-Repo; die Update-Prüfung (`/api/app-update`, Hinweis in Settings) entfällt.
- **Entkopplung:** Was Pi2Web aus Pi Web oder anderen Projekten braucht, wird übernommen; über jeder übernommenen Funktion steht ein Herkunftskommentar (Lizenz). Pi Web ist kein Maßstab mehr; keine Datenmigration von Pi Web (T9.2/1, T10.1/2).
- **T4.3/1:** Fork ab Nachricht und `/clone` während eines Laufs legen die Kopie über die Bridge an (`SessionManager.createBranchedSession`), der Lauf läuft weiter. `session_before_fork`-Hooks anderer Extensions laufen dabei nicht.
- **T5.2/1:** `--ignore-submodules=dirty` (geänderte Submodul-Commits sichtbar, kein Prozess im Submodul, per Test geprüft); Repo-Filter bleiben aus.
- **T6.3/1:** Skill-Ladefehler über `loadSkills()` in der Bridge. Dazu prüfen, was die SDK-Exporte sonst noch schließen können (eigener Prüfauftrag).
- **T6.3/2:** beide Ausweichwege wie Pi Web: `npx skills@<gepinnt> find` und git-Abruf über das gehärtete git.
- **T6.5/2:** Zeile „Code-Mode-Sandbox: nicht geprüft“ ausblenden.
- **T6.5/3:** MCP-Test als kurzer pi-Prozess mit Bridge: Beschreibung und `readOnly` über `getAllTools()` (nur der getestete Server über `createMcpExtension({ loadConfig })`); `serverInfo` bleibt unerreichbar.
- **T6.5/6:** Der Test erneuert keine Tokens (schreibgeschützte Kopie, sonst „neu anmelden“). Mit dem Test im echten Agent-Ordner (SDK-Prüfung) entfällt das Problem ohnehin.
- **T7.3/4 Worktree:** umsetzen; in der Sandbox wird das `.git` des Haupt-Repos schreibbar eingebunden.

### Ergebnis der SDK-Prüfung (Auftrag aus T6.3/1)

Zusätzlich mit SDK-Exporten lösbar und damit Klasse A: T6.1/4 (auch Extension-Provider testen), T6.2/3 (llama.cpp-Login), T6.2/4, T4.3/3 (über eine zweite `SessionManager`-Instanz statt `navigateTree`), T7.3/4 `extensions:`-Liste (Resolver, `-ne -e <pfad>`), T7.3/9 (nur bei erkanntem Konflikt), T9.3/4 (`--no-mcp` plus `createMcpExtension` mit den gewählten Servern: fail closed). T6.3/1 nimmt die Skill-Pfade aus `DefaultPackageManager.resolve(() => "skip")`, damit auch Paket-Skills erfasst sind. T10.1/8 geht teilweise schon mit der dokumentierten API (`ui_prompt_start` kind custom, `hasPendingMessages`).

Regeln dafür: `createBranchedSession` nur auf einer eigenen `SessionManager.open(file)`-Instanz, nie auf `ctx.sessionManager`; `resolve()`/`reload()` immer mit `onMissing` „skip“ (sonst installiert pi); die Bridge prüft beim Start pi's `VERSION`; keine Prototyp-Patches.

Nicht lösbar, auch mit SDK: T1.6/1 und T3.2/1 (nur per Hack), `serverInfo` (T6.5/3), sauberer Live-MCP-Status (T6.5/1), MCP-Server in der Sandbox (T8.1/1), pi's HTTP-Dispatcher (T6.6/1), `export-html` (T12.4/6).
- **T6.6/1:** Node's eingebaute Proxy-Unterstützung (`NODE_USE_ENV_PROXY`): Pi2Web setzt beim Start `HTTP(S)_PROXY` aus pi's `httpProxy` für sich und seine Kindprozesse, Loopback nie über den Proxy; Änderung wirkt nach Neustart (Hinweis in Settings). Node-Mindestversion 22.21.
- **T7.3/9:** Erkennt Pi2Web eine Alt-Extension `pi-subagents`, gibt es einen deutlichen Hinweis mit der Aufforderung, sie zu deinstallieren.
- **T7.4/1:** Freigabe-Regeln bekommen ein optionales Projekt; gespeichert nur im Zustandsordner.
- **T7.4/3:** „In dieser Session erlauben“ gilt für die ganze Chat-Session, auch über Neustarts (gespeichert pro Session im Zustandsordner, nicht in der Session-Datei); weiter nur für genau diesen Befehl oder Pfad.
- **T8.1/1:** In Sandbox-Sessions fragt die Freigabe standardmäßig vor jedem Werkzeug, das nicht von pi stammt (Extensions, MCP). Ein Schalter in Settings lässt sie ohne Nachfrage außerhalb der Sandbox laufen.
- **T8.1/3:** `/mnt`, `/media`, `/srv` verbergen. Settings schlägt Werkzeug-Ordner (nvm, cargo, `~/.local/bin` …) und weitere übliche Fälle per Klick vor, nur lesbar und ohne Dateien mit Zugangsdaten. Dazu eine Whitelist, die auch Muster (Globs) versteht.
- **T8.1/8:** Heikle Pfade (Startdateien, `~/.ssh`, `~/.gitconfig`, `~/.local/bin`, `docker.sock`, `/run` …) sind innerhalb jeder Schreib-Freigabe standardmäßig nur lesbar; ein Schalter in Settings gibt einzelne davon über eine Whitelist frei.
- **T8.1/9:** Sandbox-Ordner zusätzlich pro Session.
- **T9.3/1:** Der Builder lädt Extensions. Bei der Umsetzung prüfen, was das sonst noch bringt (Modelle, Werkzeuge, Befehle), und sinnvolle Verbesserungen vorschlagen.
- **T9.3/6:** Eigenes, einstellbares Prozesslimit für Workflows (Workflows › Settings); ein Agent-Node wartet auf einen freien Platz bis zu seinem Zeitlimit, statt fehlzuschlagen.
- **T9.4/1:** Standard-Port des öffentlichen Listeners ist `P2W_PORT + 1`.
- **T9.4/4, T9.4/6:** Flag `publicInput` im Node-Typ (auch für Plugins); IMAP- und Telegram-Trigger setzen es, Agenten dahinter arbeiten nur lesend. Datei- und Session-Trigger warnen weiter nur.
- **T9.5/3 (W4):** Workflow-Plugins laufen in einem eigenen Plugin-Prozess; ein Absturz oder eine Endlosschleife trifft den Server nicht.
- **T11.1/3 (W3):** Code-Node (JavaScript und Python) läuft in der OS-Sandbox wie pi-Sessions; ohne Sandbox-Programm ein Hinweis.
- **T11.1/6, T12.6/3:** optionales Monatsbudget pro Gerät; ist es erreicht, lehnt der Orchestrator weitere Modellanfragen ab.
- **T12.4/2:** echte Ebene „PC“ in der Sidebar über seinen Ordnern.
- **T12.4/3 Worktrees:** auf Remote-PCs nur, wenn das Ziel in einem freigegebenen Ordner des PCs liegt.
- **T12.4/6 Löschen:** Remote-Sessions lassen sich aus der Ferne nicht löschen (bleibt 409 mit Hinweis).
- **T12.5/5:** offene Delegationen in einer Datei; nach einem Neustart des Orchestrators kommt das Ergebnis als Nachbericht in die delegierende Session.
- **T12.7/3:** Node wird nicht mitinstalliert; die Meldung nennt den passenden Installationsweg je System.
- **T12.7/4:** bleibt (Prüfsumme nur für pi's Paket, `--ignore-scripts`).
- **T12.8/1:** Remote-Titel erzeugt der Runner auf dem PC (neue Kontrollmethode, Modell der Session, unter seiner Sandbox).
- **Extras:** Zweig-Zusammenfassung beim Wechsel (T7.2/1); Subagent-Aufgaben wörtlich ohne `Task: `, nie als Befehl ausgewertet (T7.3/8); `pi2web-runner sandbox|approvals on|off` (T12.3/2).
- **T1.6/1 (neue Funktion):** Will eine Extension eine eigene Oberfläche (`ctx.ui.custom`), erscheint zuerst eine Meldung, dass sie von einem Pi2Web unbekannten Plugin kommt. Angeboten wird, die Oberfläche dafür anzupassen: eine Art „Build with pi“ für die Integration des Plugins in Pi2Web. Eigene Task, Entwurf folgt.
- **Klasse C:** wird in der nächsten Runde einzeln durchgegangen.
