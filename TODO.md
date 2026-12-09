# Nächste Änderungen

Reihenfolge: Test-/CI-Grundlage → Auth/generischer App-Code → Favoriten → Offline v1 → Offline v2.

## Geparkt

- Layout-/iPhone-Rendering für den Coding-Agent prüfbar machen.
  Erst sinnvoll mit Playwright und Device-Emulation. Bis dahin nicht einplanen.

- Deploy: Server- und Key-Namen aus `~/.homelab/deploy.config` lesen, statt sie
  als Skriptparameter zu übergeben.

## 1. Test- und CI-Grundlage

Ziel: Schema- und Datenmigrationen gegen eine bestehende SQLite-DB prüfen.

Entscheidungen:

- Der Test liest `ci/test.sqlite`, falls vorhanden. Die Datei wird nie
  verändert; vor dem Testlauf wird eine lokale Kopie erzeugt.
- Die Kopie entsteht konsistent über `node:sqlite`'s `backup()` inklusive WAL.
- Ist `ci/test.sqlite` nicht vorhanden, wird ein eingefrorenes v3-Fixture aus
  `test/fixtures/v3.sql` erzeugt.
- Eigener Kompatibilitätstest; die normale Testsuite bleibt bei frischen
  temporären DBs, damit Tests isoliert bleiben.
- Geprüft werden `integrity_check`, die Migration über `Store`, Tabellen/Spalten
  und die wichtigsten Daten.
- `ci/test.ps1`, `ci/build.ps1`, `ci/deploy.ps1`.
- `deploy.ps1` im Root bleibt als dünner Wrapper.
- `ci/deploy.ps1` ruft Test und Build auf; `ci/test.ps1` kann optional einen
  Build anstoßen.
- Build-Artefakte nach `.build/`, in `.gitignore`.
- `ci/test.sqlite` in `.gitignore`.

Kein `ci/common.ps1` auf Vorrat. Gemeinsamer Code wird erst extrahiert, wenn
sich zwischen den drei Skripten echte Duplikate zeigen.

## 2. Auth und generischer App-Code

Entscheidungen:

- Magic Link für den Admin und für bereits registrierte Nutzer.
- Unbekannte Adresse: offene Anmeldeanfrage, kein Magic Link.
- Der Admin bestätigt in `/admin/sessions` sowohl neue Nutzer (Registrierung)
  als auch neue Sessions (Anmeldung). Bei einer Registrierung wird der Nutzer
  angelegt und der anfragende Browser autorisiert.
- Offene Anfragen sind 24 Stunden gültig und werden pro E-Mail gruppiert. Eine
  Freigabe autorisiert alle offenen Tokens dieser E-Mail.
- Bestehende Sessions bleiben 365 Tage gültig. Ein neuer Browser eines
  registrierten Nutzers nutzt den Magic Link.
- Admins werden bei einer neuen Registrierungsanfrage per Push informiert.
  Nicht bei jedem Retry, sondern einmal pro offener E-Mail-Anfrage.
- Für neue Sessions registrierter Nutzer ist der Magic Link der normale Weg;
  die Admin-Freigabe bleibt dort die manuelle Alternative.
- `ADMIN_EMAIL` in `config.example.json` und in die Deploy-Env aufnehmen. Das
  Seeding bleibt weiterhin auf eine neue Datenbank beschränkt.
- Keine neue Tabelle nötig; `login_tokens` und `users` reichen.

### Harte `co3d.eu`-Referenzen im App-Code entfernen

Ziel: Der Anwendungscode soll generisch sein. Deployment und Hosting bleiben
host-spezifisch; externe Nutzer bauen ihren eigenen Deploy-Prozess.

- `src/config.js`: keinen `haushalt-admin@co3d.eu`-Default mehr. `ADMIN_EMAIL`
  wird für eine neue Datenbank benötigt; sonst klare Fehlermeldung.
- `src/mailer.js`, `src/views.js`, `src/app.js`: Domain und Admin-Adresse aus
  Konfiguration bzw. Request ableiten statt fest einzubauen.
- `public/notifications.js`: Hostname zur Laufzeit aus `location.host` nehmen.
- `config.example.json` und `.env.example`: Platzhalter auf `example.com`
  umstellen.
- Tests: Admin-Adresse auf eine generische Testadresse umstellen.
- Doku: `docs/authorization.md`, `docs/notifications.md` und README anpassen.
- `website.json`, `deploy.ps1` und `docker-compose.yml` bleiben host-spezifisch.
  Sie werden nicht zu generischen Beispieldateien umgebaut.

## 3. Favoriten

Entscheidungen:

- Pro Nutzer und nur auf der Live-Einkaufsliste.
- Stern an Artikeln, nicht an Abschnitten.
- Favoriten in den Einstellungen anzeigen und entfernen.
- Ein Favorit bleibt bestehen, wenn der Listeneintrag gelöscht oder umbenannt
  wird.
- Keine Agent-Anbindung in dieser Version; siehe Assistant-Tool-Calling.

## 4. Offline-Einkauf

Ziel: Im Supermarkt ohne Empfang abhaken und Artikel hinzufügen.

Entscheidungen:

- Offline: Liste lesen, abhaken und Artikel hinzufügen.
- Löschen, Umbenennen und Sortieren bleiben online-only.
- Der Server führt eine Listen-Revision. Der Client synchronisiert mit
  `base_version` in einem Batch.
- Bei einem Revisionskonflikt antwortet der Server mit `409`; der Client
  verwirft die lokale Queue und zeigt eine Meldung. Das ist bewusst die
  einfache Variante.
- Offline hinzugefügte Artikel bekommen eine client-generierte UUID als
  `client_id`. Die kanonische ID bleibt die Integer-ID der Datenbank.
- `client_id` wird eindeutig indiziert und macht Add-Retries idempotent. Der
  Sync liefert die Zuordnung `client_id` → Integer-ID zurück.
- Kein Umbau des Primärschlüssels auf UUID.
- Ein offline hinzugefügter Artikel kann lokal direkt abgehakt werden; die
  Add-Operation trägt den Check-Status.
- Letzter Listenstand und Queue liegen pro Nutzer im `localStorage`.
- Der Service Worker cached zusätzlich die App-Hülle für `/einkauf`.
- Sync bei App-Start, `online` und `visibilitychange`; iOS hat kein
  Background Sync.

Schritte:

1. Offline lesen und abhaken.
2. Offline hinzufügen.

## 5. Assistant-Tool-Calling

Neues TODO:

- Favoriten, Kaufhistorie und ggf. To-dos als Tools statt als Vorab-Kontext.
- Voraussetzung für die Favoriten-Abfrage durch den Agenten.
- Mock-Provider und Tests berücksichtigen.

## Doku bei Umsetzung

- `docs/authorization.md`: Admin seeding und Admin-Freigabe für user Registrierung weiterer nutzer.
- `docs/data-model.md`: Favoriten, Listen-Revision und `client_id`.
- Offline-Verhalten dokumentieren, z. B. in `docs/offline.md`.
- `README.md`: Verweis auf diese Datei.
