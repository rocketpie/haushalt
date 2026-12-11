# On-Hold

- Layout-/iPhone-Rendering für den Coding-Agent prüfbar machen.
  Erst sinnvoll mit Playwright und Device-Emulation. Bis dahin nicht einplanen.

# TODO

- Server-seitiges Issue-Logging und Feedback (Plan, noch nicht umsetzen)
  Ziel: Fehler nachvollziehbar machen (Debugging und Bug-Meldung), ohne Secrets
  zu speichern. Mindestens Assistant-Fehler inklusive Request/Response. Eine
  `requestId` verbindet Log, Antwort an den Nutzer und eine spätere Meldung.
  Beispiel: ein Tool-Aufruf schlägt fehl (`unknown tool`, ungültige Argumente).
  - [ ] Scope festlegen: nur Serverfehler oder auch Assistant-Debug (Tool-Calls,
        Retries/Fallback)? Reines Log oder zusätzlich Feedback-Formular?
  - [ ] Ablage entscheiden: strukturierte JSON-Zeilen über den vorhandenen
        `logger` (Standard, Docker-Logs) vs. SQLite-Tabelle `issue_log` für eine
        Admin-Ansicht. Empfehlung: erst strukturiert loggen; DB nur, wenn eine
        Ansicht oder Retention wirklich gebraucht wird.
  - [ ] Redaktion/Privacy: API-Key, Cookies, Authorization-Header und Magic-Links
        nie loggen; Prompt-/Antworttexte nur gekürzt (z. B. 2–4 KB) und mit
        Aufbewahrungsgrenze (z. B. 30 Tage bzw. letzte 500 Einträge).
  - [ ] Assistant-Integration in `callChat`: pro Versuch URL-Host, Modell,
        Parameter (ohne Key), HTTP-Status, Response-Body (gekürzt), Retry-Grund,
        Tool-Name/-Argumente/-Ergebnis (gekürzt) und Parse-Fehler erfassen.
  - [ ] Fehlerpfade sichtbar machen: Timeout, 400-Retry, fehlende
        Tool-Unterstützung, leerer Content und ungültiges JSON als eigene
        Ereignisse loggen.
  - [ ] `requestId` pro `/api/assistant`-Aufruf erzeugen und bei Fehlern in der
        JSON-Antwort mitgeben, damit Nutzer sie in einer Meldung nennen können.
  - [ ] Feedback: bei Assistant-Fehlern in der UI „Problem melden“ mit
        vorausgefüllter `requestId`; optional `POST /api/feedback` + Admin-Liste.
  - [ ] Tests: Logger-Fake prüft Felder und Redaktion; kein API-Key im Log;
        `requestId` in Fehlerantworten; unknown tool landet im Log.
  - [ ] Retention/Cleanup an das bestehende stündliche
        `store.cleanupExpired()` anhängen, falls SQLite.
  - Offene Entscheidungen: DB vs. nur Log; Feedback-Formular jetzt oder später;
        Prompttexte speichern ja/nein; Admin-Ansicht nötig?
  - Nach den Entscheidungen: Details in `docs/` festhalten (z. B.
        `docs/logging.md`) und aus `docs/assistant.md` darauf verweisen.

- Assistant: Tool-Aufrufe gegen den echten Gateway prüfen
  (`tool_choice`, parallele Calls, 400-Verhalten). Ein abgelehntes `tools`
  endet in einem klaren Konfigurationsfehler; der echte Gateway-Test fehlt
  weiterhin. Details in docs/assistant.md.
  Favoriten als Tool nachrüsten, falls die Listen lang werden.
