# 03 · Expressions

Module: `lib/workflows/expressions/parse.ts`, `evaluate.ts`, `context.ts`, `extensions.ts`, `sandbox.ts`; Client: `components/workflows/expression/*`.

## 1. Syntax (n8n-kompatibel, D5)

- Ein Parameterwert ist eine Expression, wenn er ein String ist, der mit `=` beginnt. Das `=` gehört nicht zum Ergebnis.
- Innerhalb der Expression stehen JavaScript-Ausdrücke in `{{ … }}`. Text außerhalb wird wörtlich übernommen.
- **Typerhalt**: Besteht die Expression aus genau einem `{{ … }}` ohne Text drumherum, ist das Ergebnis der Wert des Ausdrucks mit seinem Typ (Zahl, Objekt, Array, Boolean). Sonst wird jedes Segment in einen String umgewandelt (`null`/`undefined` → leer, Objekte → JSON) und verkettet.
- Literal `{{` ohne Auswertung: `\{{`.
- Mehrzeilige Ausdrücke und IIFEs sind erlaubt: `{{ (() => { const a = 1; return a + 1 })() }}`.
- Beim Speichern werden Expressions **nur geparst** (Syntaxfehler als Issue). Ausgewertet wird zur Laufzeit je Item.

## 2. Kontextvariablen

| Variable | Bedeutung |
|---|---|
| `$json` | JSON des aktuellen Items (`$input.item.json`) |
| `$binary` | Binär-Refs des aktuellen Items (nur Metadaten) |
| `$input.item`, `.all(i?)`, `.first(i?)`, `.last(i?)`, `.params` | Eingang des aktuellen Nodes; `i` = Eingangs-Index |
| `$('Node')` | Zugriff auf einen anderen Node: `.item` (über Paired Items), `.all(branch?, runIndex?)`, `.first()`, `.last()`, `.itemMatching(i)`, `.isExecuted`, `.params` |
| `$node["Node"].json` | Legacy-Form, gleichbedeutend mit `$('Node').item.json` |
| `$prevNode.name`, `.outputIndex`, `.runIndex` | Vorgänger |
| `$workflow.id`, `.name`, `.active` | Workflow |
| `$execution.id`, `.mode`, `.resumeUrl`, `.customData.set(k, v)/get(k)/getAll()` | Execution |
| `$vars.<key>` | globale Variablen (Tabelle `variables`, nur lesen) |
| `$env.<NAME>` | Umgebungsvariablen, **nur** solche aus der Allow-List `PI_WEB_WORKFLOW_ENV_ALLOW` (Komma-Liste); sonst `undefined` und ein Hinweis |
| `$now`, `$today` | Luxon-`DateTime` in der Workflow-Zeitzone |
| `$runIndex`, `$itemIndex` | Indizes |
| `$nodeVersion` | `typeVersion` des aktuellen Nodes |
| `$jmespath(obj, expr)` | JMESPath-Abfrage |
| `$if(cond, a, b)`, `$ifEmpty(v, fallback)`, `$min(...)`, `$max(...)` | Helfer |
| `$agent` | **Pi-spezifisch**: letztes Ausgabe-Item des nächstgelegenen vorgelagerten Pi-Agent-Nodes (`.text`, `.structured`, `.sessionId`, `.costUsd`) |
| `DateTime`, `Duration`, `Interval` | Luxon |

## 3. Methoden-Erweiterungen

Wie n8n werden Datentypen um Methoden erweitert. Das geschieht **nicht durch Prototyp-Änderung**, sondern durch eine AST-Umschreibung (`x.isEmpty()` → `__ext(x, "isEmpty")()`), damit nichts außerhalb der Sandbox verändert wird. MVP-Umfang:

- **String**: `isEmpty`, `isNotEmpty`, `toNumber`, `toDateTime`, `toBoolean`, `extractEmail`, `extractUrl`, `extractDomain`, `removeTags`, `toSnakeCase`, `toCamelCase`, `toTitleCase`, `hash(alg)`, `base64Encode`, `base64Decode`, `urlEncode`, `urlDecode`, `parseJson`, `quote`.
- **Number**: `round(d)`, `floor`, `ceil`, `isEven`, `isOdd`, `format(locale, opts)`, `toBoolean`.
- **Array**: `first`, `last`, `isEmpty`, `isNotEmpty`, `pluck(...keys)`, `unique(key?)`, `sum`, `average`, `min`, `max`, `chunk(n)`, `compact`, `difference(arr)`, `intersection(arr)`, `union(arr)`, `randomItem`, `smartJoin(k, v)`.
- **Object**: `isEmpty`, `isNotEmpty`, `keys`, `values`, `hasField(k)`, `removeField(k)`, `merge(o)`, `compact`, `toJsonString`, `urlEncode`.
- **DateTime** (Luxon): `format(fmt)`, `plus`, `minus`, `startOf`, `endOf`, `diffTo(other, unit)`, `isBetween`, `toISO`.

Weitere Methoden kommen schrittweise dazu; die Liste ist auch die Quelle für das Autocomplete.

## 4. Auswertung und Sandbox

- Jeder Ausdruck wird einmal zu einer Funktion kompiliert (Cache nach Quelltext, LRU 5 000) und je Item mit einem eingefrorenen Kontextobjekt aufgerufen.
- Ausführung in `node:vm` (`vm.Script` mit `runInContext` in einem eigenen Kontext je Execution):
  - Der Kontext enthält nur die Variablen aus §2 und erlaubte Globals (`Math`, `JSON`, `Date`, `Number`, `String`, `Array`, `Object`, `Boolean`, `RegExp`, `parseInt`, `parseFloat`, `isNaN`, `encodeURIComponent`, `decodeURIComponent`, `Intl`).
  - Nicht vorhanden: `require`, `process`, `globalThis`-Zugriff auf den Host, `Function`-Konstruktor (wird im AST abgelehnt), `eval`, `import()`, `setTimeout`.
  - `constructor`-Ketten zum Host werden durch das Kopieren der Daten in den Kontext (strukturierter Klon) und das Ablehnen von `__proto__` und `constructor`-Zugriffen im AST verhindert.
  - Timeout **1 s je Ausdruck** (`timeout`-Option von `runInContext`).
- **Wichtig**: `node:vm` ist **keine Sicherheitsgrenze** gegen bösartige Autoren. Das ist bei Single-User (D2) akzeptiert: Der Workflow-Autor darf ohnehin Bash ausführen. Die Sandbox schützt die **Stabilität** (Endlosschleife, versehentliche Host-Änderung) und verhindert, dass **Daten** (Webhook-Payloads) als Code ausgeführt werden: Daten werden nie in Ausdrücke interpoliert, sondern nur als Werte übergeben.
- **Fehler**: Syntax- und Laufzeitfehler werden zu `expression_error` mit Node, Parameter und Item-Index. Zugriffe auf nicht vorhandene Felder ergeben `undefined` (kein Fehler, wie n8n), `$('Unbekannt')` wirft `node_not_found`.
- **Secrets**: `getCredentials` ist in Expressions nicht verfügbar. Credential-Werte erscheinen nie im Ausdruckskontext.

## 5. Vorschau und Autocomplete (Editor)

- `POST /api/workflows/expression/preview` mit `{ workflow, nodeName, parameterPath, expression, itemIndex, runIndex }`. Der Server wertet gegen die letzten Run-Daten der Editor-Sitzung oder gegen Pin-Data aus und antwortet `{ ok: true, value, type } | { ok: false, error }`. Die Antwort wird im Client 150 ms entprellt angefordert.
- Gibt es keine Daten, zeigt die Vorschau „Führe vorherige Nodes aus, um eine Vorschau zu sehen“.
- **Autocomplete** (CodeMirror): Wurzeln aus §2; nach `$json.` bzw. `$('Node').item.json.` die Felder aus dem **Schema** der verfügbaren Daten (Typen aus Run- oder Pin-Data abgeleitet, verschachtelt); nach einem Wert die Methoden aus §3 passend zum Typ; Node-Namen nach `$('`.
- **Syntax-Hervorhebung**: Expression-Segmente farbig, ungültige rot; das Ergebnis erscheint unter dem Feld (Typ-Badge, gekürzter Wert, „mehr anzeigen“).
- **Drag-and-Drop aus dem Input**: Feld auf ein Parameterfeld ziehen fügt an der Cursorposition `{{ $json.pfad }}` ein (direkter Vorgänger) bzw. `{{ $('Node').item.json.pfad }}` (entfernter Node). Ein Fixed-Feld wird dabei automatisch zur Expression. Pfade mit Sonderzeichen nutzen Klammern (`$json["mein feld"]`).
