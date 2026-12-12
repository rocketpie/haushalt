# On-Hold

- Layout-/iPhone-Rendering für den Coding-Agent prüfbar machen.
  Erst sinnvoll mit Playwright und Device-Emulation. Bis dahin nicht einplanen.

# TODO

- Server-seitiges Issue-Logging und Feedback (Plan, noch nicht umsetzen)
  Ziel: Fehler nachvollziehbar machen (Debugging und Bug-Meldung), ohne Secrets
  zu speichern. Mindestens Assistant- und Tool-Aufrufe mit vollem
  Request/Response. Eine `requestId` verbindet Log, API-Antwort und Feedback.

  Ablage: JSONL-Dateien unter `DATA_DIR/log/`, bewusst nicht im Backup.
  ```
  log/rolling/<YYYY-MM-DD>/events.jsonl     auto, 7 Tage
  log/rolling/<YYYY-MM-DD>/<id>.png         auto, mit dem Tag löschen
  log/manual/<id>.jsonl                     manuell, nie automatisch löschen
  log/manual/<id>.png                       mit dem Eintrag löschen
  ```
  Verzeichnisse 0700, Dateien 0600. Nichts davon wird statisch ausgeliefert.

  - [ ] Datei-Logger bauen: `rolling` tageweise anhängen, `manual` als eigene
        Datei pro Eintrag schreiben. Schreibfehler dürfen Requests nie
        abbrechen; Fallback ist die Konsole.
  - [ ] Jeden bestehenden `logger.info/warn/error`-Aufruf strukturiert als
        `server_log` (auto) persistieren. Die Konsolenausgabe bleibt wie heute.
  - [ ] Event-Schema: `id`, `created_at`, `level`, `kind`, `retention`,
        `request_id`, `email`, `route`, `event`, `message`, `data`,
        optional `screenshot`. Maximal ca. 1 MB pro Eintrag, danach mit
        `truncated`-Marker kürzen.
  - [ ] Retention: `auto` nach 7 Tagen löschen (bestehendes stündliches
        Cleanup erweitern), `manual` nur durch Admin-Löschen entfernen.
  - [ ] Privacy: Authorization/API-Key, Cookies und Magic-Links redigieren.
        Prompt- und Antwortinhalte sonst vollständig speichern; keine
        proaktive Suche nach Secrets in Logs.
  - [ ] Assistant: pro `/api/assistant` und `/api/shopping/prepare/apply`
        eine `requestId` erzeugen und in Erfolgs- und Fehlerantwort
        (JSON und Header) zurückgeben.
  - [ ] `callChat`: jeden Versuch vollständig loggen: Phase, Versuch, Modell,
        URL-Host, Header (redigiert), kompletter Request-Body, HTTP-Status,
        Response-Header und -Body, Dauer, geparste Tool-Calls, Fehler/Stack,
        Retry-Grund. Response zuerst als Text lesen, damit auch ungültiges
        JSON erhalten bleibt.
  - [ ] Assistant-Request puffern: Einträge erst am Ende des Requests
        schreiben. Ohne Fehler alle nach `rolling` (auto). Bei Fehler,
        Tool-Fehler, Timeout, Fallback oder Parse-Fehler alle Einträge nach
        `manual` plus eine `assistant.request_failed`-Zusammenfassung. Damit
        bleibt auch ein erfolgreicher erster Call erhalten, wenn erst der
        zweite Call oder `apply` scheitert.
  - [ ] `assistant.request_started` sofort als auto-Eintrag in `rolling`
        schreiben (requestId, User, Route, Seite, Text), damit ein
        Prozess-Crash sichtbar bleibt. Der endgültige Eintrag enthält den
        vollen Inhalt.
  - [ ] Tool-Aufrufe loggen: Name, rohe und geparste Argumente, Ergebnis,
        Dauer, Fehler. `unknown tool` und ungültige Argumente sind manuelle
        `assistant_error`.
  - [ ] `parsePlan`/`parseSections`-Fehler mit rohem Inhalt als manuellen
        Fehler loggen.
  - [ ] Feedback: `?!`-Button neben den Einstellungen im eingeloggten Header.
        Modal mit Textfeld („Was ist umständlich / Fehler / wie soll es
        stattdessen sein“), optionalem Screenshot (PNG/JPEG/WebP, max. 5 MB),
        aktuellem Pfad und optionaler `requestId` aus dem letzten
        Assistant-Fehler.
  - [ ] Feedback-API nur authentifiziert: `POST /api/feedback`
        (`requireApiAuth`, Rate-Limit) und `PUT /api/feedback/:id/screenshot`
        (`requireApiAuth`, roher Image-Body, Magic-Bytes prüfen). Feedback
        landet direkt unter `log/manual/`.
  - [ ] Feedback mit `requestId`: passende `rolling`-Einträge beim Absenden
        nach `manual` kopieren, damit der Kontext die 7-Tage-Löschung
        überlebt. Im Admin nach `id` deduplizieren.
  - [ ] Admin-Ansicht `/admin/issues` (nur `requireApiAdmin`, Link von den
        Admin-Seiten): Reiter „Zur Prüfung“ (`manual`, löschbar) und
        „Rolling (7 Tage)“ (read-only). Detail mit Pretty-JSON,
        Request/Response, Tool-Calls und Screenshot. Screenshot nur über eine
        authentifizierte Admin-Route, nie statisch.
  - [ ] Admin-Löschen entfernt `manual/<id>.jsonl` und `manual/<id>.png`.
        Rolling-Einträge verschwinden automatisch mit ihrem Tagesverzeichnis.
  - [ ] Tests: Retention/Löschung, manuelle Direktablage,
        Assistant-Puffer (Erfolg -> auto, späterer Fehler -> manual),
        `requestId` in Antworten, unknown tool -> manual, kein API-Key im Log,
        Auth auf Feedback und Logs, Screenshot-Validierung, Admin-Löschen.
  - [ ] Nach der Umsetzung: Details in `docs/logging.md` festhalten
        (Event-Schema, Retention, Privacy, Admin, Feedback) und aus
        `docs/assistant.md` darauf verweisen.

- Assistant: Tool-Aufrufe gegen den echten Gateway prüfen
  (`tool_choice`, parallele Calls, 400-Verhalten). Ein abgelehntes `tools`
  endet in einem klaren Konfigurationsfehler; der echte Gateway-Test fehlt
  weiterhin. Details in docs/assistant.md.
  Favoriten als Tool nachrüsten, falls die Listen lang werden.
