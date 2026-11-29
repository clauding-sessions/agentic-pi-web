# 04 · Code-Node (JavaScript und Python, D6)

Node-Typ `core.code`, Module `lib/workflows/nodes/code.ts`, `lib/workflows/code/js-runner.ts`, `lib/workflows/code/js-worker.mjs`, `lib/workflows/code/py-runner.ts`, `lib/workflows/code/py_runner.py`.

## 1. Parameter

| Parameter | Typ | Default | Beschreibung |
|---|---|---|---|
| `language` | `javaScript` \| `python` | `javaScript` | |
| `mode` | `runOnceForAllItems` \| `runOnceForEachItem` | `runOnceForAllItems` | wie n8n |
| `jsCode` / `pythonCode` | code | Beispielcode | Editor: CodeMirror mit Sprache und Autocomplete |
| `timeoutMs` | number | 30 000 | 100..600 000 |

## 2. Programmiermodell (n8n-kompatibel)

**JavaScript**
- *Für alle Items*: `$input.all()`, `$input.first()`, `items` (Alias), alle Variablen aus 03 §2. Rückgabe: Array von Items (`{ json }`) oder Array von Objekten (werden zu `{ json }` verpackt). `async`/`await` erlaubt; Top-Level `return` ist erlaubt (Code wird in eine async-Funktion gelegt).
- *Je Item*: `$input.item`, `$json`; Rückgabe: ein Item oder ein Objekt.
- `console.log(...)` landet im NDV unter „Konsole“ (max. 200 Zeilen, je 2 KB) und im Server-Log bei Debug-Level.
- Erlaubte Module: keine per Default. `PI_WEB_WORKFLOW_JS_ALLOW` (Komma-Liste, z. B. `lodash,dayjs`) erlaubt `require()` dieser Pakete aus dem `node_modules` von Pi Web bzw. einem konfigurierten Verzeichnis `PI_WEB_WORKFLOW_JS_MODULES_DIR`.

**Python**
- *Für alle Items*: `_input.all()`, `_input.first()`, `_input.last()`, `_items`, `_node("Name").all()`, `_vars`, `_now`, `_workflow`, `_execution`. Rückgabe: Liste von Dicts (`[{"json": {...}}]` oder `[{...}]`).
- *Je Item*: `_input.item`, `_json`; Rückgabe: ein Dict.
- `print()` landet in der Konsole des NDV (wie JS).
- Python-Daten sind **Kopien** (JSON-Roundtrip). Zugriff auf andere Nodes beschränkt sich auf deren Items (kein `$('Node').item`-Pairing in Python im MVP; `_node("Name").first()` und `.all()` funktionieren).
- Erlaubte Pakete: Standardbibliothek. Zusätzliche Pakete nur über ein vom Betreiber vorbereitetes venv (`PI_WEB_WORKFLOW_PYTHON`, Pfad zum Interpreter, Default `python3` im `PATH`).

## 3. JavaScript-Runner

- **Worker-Pool** aus `worker_threads` (Größe `min(4, os.availableParallelism())`), `resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 64, stackSizeMb: 4 }`.
- Ablauf: Hauptthread serialisiert Eingabe-Items und den Kontext für §2 (nur Daten, per `structuredClone`) → Worker führt den Code in `vm` aus → Ergebnis zurück → Validierung im Hauptthread.
- Funktionen wie `$('Node').item` brauchen Run-Daten. Der Worker bekommt dafür einen **schreibgeschützten Snapshot** der Run-Daten der Vorfahren (begrenzt auf 16 MB; darüber nur `$input`, mit Hinweis).
- **Timeout**: Der Hauptthread beendet den Worker (`worker.terminate()`) nach `timeoutMs` und ersetzt ihn. Ebenso bei Heap-Überlauf (Fehler `code_memory_exceeded`).
- Abbruch über `ctx.signal` beendet den Worker sofort.

## 4. Python-Runner

- Je Ausführung ein Subprozess: `<python> -I -X utf8 -u lib/workflows/code/py_runner.py`, `cwd` = leeres temporäres Verzeichnis, Umgebung nur `PATH`, `LANG`, `HOME` (temporär) und `PYTHONDONTWRITEBYTECODE=1`.
- Protokoll: eine JSON-Zeile mit `{ code, mode, items, context }` über stdin; Antwort als JSON-Zeile mit Präfix `__PI_RESULT__` auf stdout, alles andere auf stdout/stderr ist Konsole. Maximale Ausgabegröße 32 MB.
- **Limits** im Runner über `resource.setrlimit`: `RLIMIT_AS` 512 MB, `RLIMIT_CPU` = `ceil(timeoutMs/1000) + 1`, `RLIMIT_NOFILE` 64, `RLIMIT_NPROC` 0 (keine Kindprozesse, wo das Betriebssystem es erlaubt). Zusätzlich Wall-Clock-Timeout im Hauptprozess (`SIGKILL`).
- Die Ausführung pro Item (`runOnceForEachItem`) läuft in **einem** Prozess über alle Items (keine N Prozesse).
- **Verfügbarkeit**: Beim Start prüft Pi Web `python3 --version` (≥ 3.10). Fehlt Python, ist die Sprache im Node grau mit dem Hinweis „Python ist auf diesem Server nicht installiert“; ein Lauf schlägt mit `python_unavailable` fehl.
- **Docker** (siehe 12): Das Runtime-Image installiert `python3` (Debian bookworm: 3.11).

## 5. Sicherheitseinordnung

- Code-Nodes führen Code des **Workflow-Autors** aus. Bei Single-User (D2) hat dieser Autor ohnehin Shell-Zugriff über Agents und Execute Command; Code-Nodes sind also **keine neue Berechtigung**.
- Die Limits schützen **Stabilität** (kein Absturz und kein Hängen des Servers), nicht gegen einen böswilligen Autor. Python-Code hat Zugriff auf das Dateisystem und das Netz des Pi-Web-Benutzers. Das wird im NDV als Hinweis gezeigt.
- Von „Build with pi“ erzeugter Code erscheint immer als Diff und wird erst nach ausdrücklicher Übernahme gespeichert (siehe 10).

## 6. Fehler

| Code | Wann |
|---|---|
| `code_syntax_error` | Kompilierfehler (mit Zeile und Spalte, im Editor markiert) |
| `code_runtime_error` | geworfene Exception (Meldung, Zeile; Stacktrace in der Konsole) |
| `code_timeout` | Zeitlimit überschritten |
| `code_memory_exceeded` | Heap-/Speicherlimit |
| `code_invalid_return` | Rückgabe hat nicht das erwartete Format (mit Beispiel des Erwarteten) |
| `python_unavailable` | kein Interpreter |
