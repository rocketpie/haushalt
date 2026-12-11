# On-Hold

- Layout-/iPhone-Rendering für den Coding-Agent prüfbar machen.
  Erst sinnvoll mit Playwright und Device-Emulation. Bis dahin nicht einplanen.

# TODO

- server side issue logging
  purpose: error / debug logging, bug reporting?  
  eg. a tool call response goes wrong (unknown tool) 

- Assistant: Kaufhistorie als Tool statt Vorab-Kontext
  Ziel: Tokens sparen (aktuell bis zu 200 Verlaufszeilen in jedem Prompt, auch
  wenn die Anfrage sie nicht braucht) und Drill-down erlauben ("wann habe ich
  X gekauft?"). Favoriten fehlen dem Assistenten heute noch ganz.

  Entscheidungen:
  - Höchstens 2 Modellaufrufe:
    1. Systemprompt + kompakter Kontext + Anfrage + Tool-Definitionen, ohne
       `response_format`. Antwortet das Modell direkt mit Plan-JSON, bleibt es
       bei einem Aufruf.
    2. Nur wenn Aufruf 1 `tool_calls` liefert: Ergebnisse als `tool`-Messages
       anhängen, zweiter Aufruf mit `response_format: json_object` und ohne
       `tools`. Danach unverändert `parsePlan` → `normalizePlan` → `apply`.
  - Nur Lesetools. Schreib-Tools (`add_shopping_item`, `add_todo`) entfallen
    bewusst: mit 2 Aufrufen stünden Lesetool-Ergebnisse erst im 2. Aufruf zur
    Verfügung, in dem keine Tools mehr erlaubt sind. "Üblich"/"wie immer"
    bräuchte sonst 3 Aufrufe. Schreiben bleibt im bestehenden Plan-Pfad
    (Dedupe, Limits, Snapshots als Undo).
  - Ein Tool, knapp gehalten (jedes Schema kostet Tokens bei jedem Aufruf):
    `query_shopping_history({ "name": "optionaler Teilstring" })` →
    `Store.queryShoppingHistory` (letzte Käufe + Kennzahlen), `name` filtert
    für Drill-down. Ergebnisse serverseitig kürzen und begrenzen.
    `queryShoppingHistory` um `last_quantity`/`days_since_last` ergänzen, damit
    die Prompt-Regel "Anzahl und letztes Kaufdatum" belegbar bleibt.
  - Favoriten und offene Einträge/To-dos bleiben inline: wenige Namen, billiger
    als ein zusätzliches Schema plus Roundtrip; offene Namen braucht
    `normalizePlan` ohnehin. Nur der Verlauf verschwindet aus `formatContext`.
    `buildContext` bleibt vollständig, weil der Mock-Provider und
    `normalizePlan` die Stats nutzen.
  - "Aktuelle Seite" (Einkaufsliste/To-dos) in den Kontext: Client schickt den
    Pfad mit, Server mappt auf bekannte Seiten, keine freien Client-Texte in
    den Prompt.
  - Gateway-Fallback: lehnt der Endpunkt `tools` ab (400, wie heute schon bei
    `response_format`), einmal pro Prozess auf den bisherigen Ein-Aufruf-Pfad
    mit vollem Kontext zurückfallen, per `logger.warn` melden und den Zustand
    merken statt jede Anfrage mit einem 400 zu beginnen.
  - Latenz/Kosten: maximal 2 × `timeoutMs`.

  Umsetzung in `src/assistant.js`:
  - `callChat` liefert `{ content, toolCalls }` statt nur `content`.
  - `TOOL_DEFINITIONS` + `runTool(name, args, { store, email, today })` mit
    Namens-/Argumentprüfung, Clamping und gekürzter JSON-Antwort; unbekanntes
    Tool und ungültige Argumente gehen als Fehler-Ergebnis an das Modell, nie
    an den Store.
  - `SYSTEM_PROMPT`: Verlaufsregeln bleiben, plus Hinweis, den Verlauf über das
    Tool zu holen und nichts zu erfinden.

  Tests (`test/assistant.test.js`, Fake-`fetchImpl` wie beim Adapter-Test):
  - Tool-Runde (1. Antwort `tool_calls`, 2. Antwort Plan-JSON).
  - Direktantwort ohne Tool-Call → genau ein Request.
  - `tools`-400 → Fallback mit vollem Kontext, kein zweiter Fehlversuch.
  - Unbekanntes Tool, ungültige Argumente, `name`-Filter.
  - `x-opencode-session` bleibt, `apply`/Dedupe unverändert.
  - Mock-Provider bleibt kontextbasiert (kein Umbau).

  Offen: Favoriten als Tool nachrüsten, falls die Listen lang werden;
  `tool_choice`/Parallel-Calls je Gateway beobachten (der echte Gateway-Test
  fehlt, siehe "server side issue logging").