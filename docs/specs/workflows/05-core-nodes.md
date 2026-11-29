# 05 · Core-Nodes

Alle Nodes liegen in `lib/workflows/nodes/` und werden über die Registry (siehe 11) registriert. Für jeden Node gilt: Parameter mit dem Zeichen **ƒ** sind Expression-fähig (Default für alle Text-, Zahl- und Boolean-Parameter, außer es steht „fix“ dabei). Trigger stehen in 07, der Pi Agent und seine Sub-Nodes in 06.

Spalte **Phase**: In welcher Phase der Node kommt (MVP = P0–P3b).

## Übersicht

| Typ | Name | Kategorie | Ein / Aus | Phase |
|---|---|---|---|---|
| `core.set` | Edit Fields (Set) | Datentransformation | 1 / 1 | P0 |
| `core.if` | If | Flow | 1 / 2 (`true`, `false`) | P0 |
| `core.merge` | Merge | Flow | 2..10 / 1 | P0 |
| `core.noOp` | No Operation | Core | 1 / 1 | P0 |
| `core.stickyNote` | Sticky Note | Core | – | P1 |
| `core.executeWorkflow` | Execute Workflow | Flow | 1 / 1 | P2 |
| `core.stopAndError` | Stop and Error | Flow | 1 / 0 | P2 |
| `core.respondToWebhook` | Respond to Webhook | Core | 1 / 1 | P2 |
| `pi.notify` | Pi Notify | Pi | 1 / 1 | P2 |
| `core.switch` | Switch | Flow | 1 / n | P4 |
| `core.filter` | Filter | Flow | 1 / 1 (+ verworfen) | P4 |
| `core.loopOverItems` | Loop Over Items | Flow | 1 / 2 (`done`, `loop`) | P4 |
| `core.wait` | Wait | Flow | 1 / 1 | P4 |
| `core.code` | Code | Core | 1 / 1 | P4 (siehe 04) |
| `core.sort`, `core.limit`, `core.aggregate`, `core.splitOut`, `core.removeDuplicates`, `core.summarize`, `core.renameKeys`, `core.dateTime`, `core.crypto`, `core.compareDatasets`, `core.html`, `core.markdown`, `core.xml`, `core.convertToFile`, `core.extractFromFile`, `core.compression` | Daten | Datentransformation | 1 / 1 | P4 |
| `core.executeCommand` | Execute Command | Aktionen | 1 / 1 | P4 |
| `core.readWriteFiles` | Read/Write Files | Aktionen | 1 / 1 | P4 |
| `pi.git` | Git | Pi | 1 / 1 | P4 |
| `pi.session` | Pi Session | Pi | 1 / 1 | P4 |
| `core.approval` | Send and Wait for Approval | Human in the loop | 1 / 2 (`approved`, `rejected`) | nach MVP (D4) |

## Gemeinsame Bausteine

**Bedingungen** (If, Filter, Switch-Regeln) nutzen denselben Editor wie n8n. Eine Bedingung ist `{ leftValue ƒ, operator, rightValue ƒ }`, kombiniert mit `and` / `or`. Operatoren nach Typ:

| Typ | Operatoren |
|---|---|
| String | exists, notExists, isEmpty, isNotEmpty, equals, notEquals, contains, notContains, startsWith, notStartsWith, endsWith, notEndsWith, regex, notRegex |
| Number | exists, notExists, equals, notEquals, gt, lt, gte, lte |
| Boolean | exists, notExists, true, false, equals, notEquals |
| DateTime | exists, notExists, equals, notEquals, after, before, afterOrEquals, beforeOrEquals |
| Array | exists, notExists, isEmpty, isNotEmpty, contains, notContains, lengthEquals, lengthNotEquals, lengthGt, lengthLt, lengthGte, lengthLte |
| Object | exists, notExists, isEmpty, isNotEmpty |

Optionen: `caseSensitive` (Default true), `typeValidation: "strict" | "loose"` (Default strict; bei strict führt ein falscher Typ zu einem Fehler mit dem Hinweis „loose aktivieren“, wie n8n).

## P0

### Edit Fields (Set) · `core.set`
| Parameter | Typ | Default |
|---|---|---|
| `mode` | `manual` \| `raw` | manual |
| `assignments` | Liste `{ name ƒ, type: string\|number\|boolean\|array\|object, value ƒ }` | [] |
| `jsonOutput` ƒ | JSON (nur raw) | `{}` |
| `includeOtherFields` | boolean | false |
| `include` | `all` \| `selected` \| `except` (wenn includeOtherFields) | all |
| `fields` | Komma-Liste (bei selected/except) | |
| `options.dotNotation` | boolean | true: `a.b` setzt verschachtelt |
| `options.ignoreConversionErrors` | boolean | false |

Pro Item. Typkonvertierung wie n8n (`"5"` → 5 bei number, sonst Fehler `type_conversion_failed`).

### If · `core.if`
`conditions` (Bedingungsgruppe, s. o.). Pro Item; Items, die zutreffen, gehen an `true`, die anderen an `false`. `pairedItem` bleibt erhalten.

### Merge · `core.merge`
| Parameter | Werte |
|---|---|
| `numberInputs` | 2..10 (fix) |
| `mode` | `append` · `combineByFields` · `combineByPosition` · `combineAll` (Kreuzprodukt) · `chooseBranch` |
| `fieldsToMatch` | Liste `{ field1, field2 }` (combineByFields) |
| `joinMode` | `keepMatches` · `keepNonMatches` · `keepEverything` · `enrichInput1` · `enrichInput2` |
| `outputDataFrom` | `both` · `input1` · `input2` (bei keepMatches) |
| `chooseBranch` | Index des Eingangs, dessen Items weitergehen (chooseBranch) |
| `options.clashHandling` | `preferInput1` · `preferInput2` · `addSuffix` |
| `options.fuzzyCompare` | boolean |
| `options.includeUnpaired` | boolean (combineByPosition) |

**Fehlende Eingänge** (02 §3.5): `append` gibt die vorhandenen aus; `chooseBranch` gibt nichts aus, wenn der gewählte Eingang fehlt; die `combine*`-Modi behandeln einen fehlenden Eingang als leere Liste.

### No Operation · `core.noOp`
Reicht Items unverändert durch.

## P1–P2

### Sticky Note · `core.stickyNote`
Kein ausführbarer Node. `content` (Markdown, gerendert mit `components/MarkdownBody.tsx`), `width`, `height`, `color` (1..7, gemappt auf Theme-Tokens, D10).

### Execute Workflow · `core.executeWorkflow`
| Parameter | Typ | Default |
|---|---|---|
| `source` | `database` \| `parameter` | database |
| `workflowId` | Resource-Locator (Liste der Workflows) ƒ | |
| `workflowJson` | JSON (bei parameter) | |
| `mode` | `once` (alle Items in einem Aufruf) \| `each` (ein Aufruf je Item) | once |
| `waitForCompletion` | boolean | true |
| `inputs` | Abbildung auf das Input-Schema des Ziels (wenn dessen Trigger eines definiert) | |

Startet eine Execution im Modus `integrated` mit `parent_execution_id`. Ausgabe: die Items des letzten ausgeführten Nodes des Ziel-Workflows (n8n-Verhalten). Ohne `waitForCompletion` werden die Eingangs-Items sofort durchgereicht. Ziel mit `callerPolicy: "none"` → Fehler `caller_not_allowed`. Rekursionstiefe max. 10 (`subworkflow_depth_exceeded`).

### Stop and Error · `core.stopAndError`
`errorType: "message" | "object"`, `errorMessage` ƒ bzw. `errorObject` ƒ. Beendet die Execution mit `error` (löst den Error-Workflow aus).

### Respond to Webhook · `core.respondToWebhook`
| Parameter | Werte |
|---|---|
| `respondWith` | `firstIncomingItem` · `allIncomingItems` · `json` ƒ · `text` ƒ · `binary` · `redirect` ƒ · `noData` |
| `options.responseCode` | 100..599, Default 200 |
| `options.responseHeaders` | Liste `{ name, value ƒ }` |
| `options.responseKey` | Feld, das statt des ganzen Items gesendet wird |

Nur wirksam, wenn der auslösende Webhook `responseMode: "responseNode"` hat; sonst Hinweis. Wird er erreicht, antwortet der Webhook sofort, die Execution läuft weiter. Wird er nicht erreicht, antwortet der Webhook bei Ende mit 500 `No response node reached`. Ein zweiter Respond-Node in derselben Execution wird ignoriert (Hinweis).

### Pi Notify · `pi.notify`
| Parameter | Typ | Default |
|---|---|---|
| `title` ƒ | string | Workflow-Name |
| `body` ƒ | string | |
| `url` ƒ | string | Link auf die Execution |
| `urgency` | `normal` \| `high` | normal |

Sendet Web-Push an alle registrierten Geräte (`lib/web-push.ts`; neue Funktion `notifyWorkflow({ title, body, url })`). Ohne Abonnements: Hinweis, kein Fehler. Läuft einmal pro Execution-Lauf des Nodes, nicht pro Item (bei mehreren Items: `body` des ersten Items, plus „und N weitere“).

## P4

### Switch · `core.switch`
`mode: "rules" | "expression"`. Bei *rules*: Liste von Regeln (Bedingungsgruppe plus optionaler Ausgangsname), `options.fallbackOutput: "none" | "extra" | <index>`, `options.allMatchingOutputs` (Default false: nur die erste passende Regel). Bei *expression*: `numberOutputs` (fix) und `output` ƒ (Index).

### Filter · `core.filter`
Bedingungsgruppe; Items, die nicht zutreffen, werden verworfen (`options.alwaysOutputData` wie Node-Setting). Optional zweiter Ausgang „verworfen“ (`options.discardedOutput`).

### Loop Over Items · `core.loopOverItems`
`batchSize` ƒ (Default 1), `options.reset` ƒ (Boolean). Erster Lauf: teilt die Eingangs-Items in Batches, gibt den ersten Batch auf `loop` aus. Jeder weitere Lauf (Rückführung vom Ende der Schleife) gibt den nächsten Batch aus. Sind alle Batches verarbeitet, gehen die **gesammelten Ergebnisse aller Rückführungen** auf `done`. Zustand liegt in der Execution (nicht in `staticData`). `$('Loop Over Items').context.noItemsLeft` und `.currentRunIndex` sind verfügbar.

### Wait · `core.wait`
| `resume` | Parameter |
|---|---|
| `timeInterval` | `amount` ƒ, `unit` (seconds..days) |
| `specificTime` | `dateTime` ƒ (in Workflow-Zeitzone) |
| `webhook` | `httpMethod`, `responseMode`, `limitWaitTime`, `options.webhookSuffix`; Resume über `$execution.resumeUrl` |

Unter 65 s wartet die Engine im Prozess (Slot bleibt belegt, wie n8n); ab 65 s geht die Execution auf `waiting` und gibt den Slot frei.

### Daten-Nodes (Kurzspezifikation)
| Node | Kernparameter |
|---|---|
| Sort | `type: simple \| random \| code`, Felder mit Richtung |
| Limit | `maxItems`, `keep: firstItems \| lastItems` |
| Aggregate | `aggregate: individualFields \| allItemData`, Felder, `destinationFieldName`, `options.mergeLists`, `options.keepMissing` |
| Split Out | `fieldToSplitOut`, `include: noOtherFields \| allOtherFields \| selectedOtherFields` |
| Remove Duplicates | `operation: removeWithinItems \| removeFromPreviousExecutions` (mit `staticData`, Historie max. 10 000 Keys), Vergleich `allFields \| allFieldsExcept \| selectedFields` |
| Summarize | Gruppierung und Aggregationen (count, countUnique, sum, avg, min, max, concatenate, append) |
| Rename Keys | Liste `{ currentKey, newKey }`, optional Regex |
| Date & Time | `addToDate`, `subtractFromDate`, `formatDate`, `getTimeBetweenDates`, `extractDate`, `roundDate`, `getCurrentDate` |
| Crypto | `hash` (md5, sha1/256/384/512), `hmac`, `sign`, `generate` (uuid, random string) |
| Compare Datasets | zwei Eingänge, Felder, Ausgänge: nur A, gleich, unterschiedlich, nur B |
| HTML | `extractHtmlContent` (CSS-Selektoren), `generateHtmlTemplate`, `convertToHtmlTable` |
| Markdown | Markdown ↔ HTML |
| XML | XML ↔ JSON |
| Convert to / Extract from File | CSV, TSV, JSON, Text, HTML, ICS, XLSX/ODS (XLSX nur, wenn ein MIT-Parser ohne Lookbehind gebündelt werden kann; sonst P6) |
| Compression | zip/gzip packen und entpacken |

### Execute Command · `core.executeCommand`
| Parameter | Typ | Default |
|---|---|---|
| `cwd` | Projekt-Picker ƒ | Projekt des Workflows bzw. erster Agent-Node |
| `command` ƒ | string (mehrzeilig) | |
| `executeOnce` | boolean | true |
| `timeoutMs` | number | 60 000 |
| `env` | Liste `{ name, value ƒ }` | |

Läuft mit `bash -lc` in der Projekt-Umgebung von `lib/project-command-env.ts` (wie Pis Shell-Tool). Ausgabe `{ exitCode, stdout, stderr }` (je max. 1 MB, gekürzt mit Hinweis). Exit-Code ≠ 0 → Fehler `command_failed` (mit `onError` steuerbar). `cwd` MUSS in der Allow-List liegen.

### Read/Write Files · `core.readWriteFiles`
`operation: read | write`. *read*: `fileSelector` ƒ (Glob innerhalb erlaubter Roots), Ausgabe je Datei ein Item mit Binärdaten. *write*: `fileName` ƒ, `dataPropertyName` (Binärfeld), `options.append`. Prüfung über `lib/path-security.ts` und `lib/file-access.ts`; Symlinks aus den Roots hinaus werden abgelehnt.

### Git · `pi.git`
`operation: status | diff | log | add | commit | push | pull | createBranch | checkout | tag`; `repository` (Projekt-Picker ƒ); je Operation passende Parameter (Nachricht, Branch, Remote, Pfade). Push/Pull nutzen die Git-Credentials der Umgebung (`lib/git-environment.ts`) oder ein optionales Token-Credential (`gitToken`). Ausgabe strukturiert (z. B. `status` als Liste geänderter Dateien wie `lib/git-status.ts`).

### Pi Session · `pi.session`
`operation: rename | archive | pin | unpin | exportHtml | exportMarkdown | getStats | getTranscript`; `sessionId` ƒ (Default `{{ $agent.sessionId }}`). Nutzt die bestehenden Routinen (`lib/session-ui-state.ts`, Export-Route, `lib/session-markdown.ts`, `lib/session-stats.ts`).

## Nach dem MVP

### Send and Wait for Approval · `core.approval`
`message` ƒ (Markdown), `approvalOptions: approveOnly | approveAndReject | freeText`, `limitWaitTime`, `notify` (Web-Push, Default an). Die Execution geht auf `waiting`. Die Antwort kommt über die Approval-Karte in Pi Web (Executions, Benachrichtigung) oder über den signierten Link. Ausgabe `{ approved, response?, respondedAt }` an `approved` bzw. `rejected`.
