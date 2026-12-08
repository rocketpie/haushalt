# Anzeige

- Einstellungen bekommen ein Zahnrad oben rechts, dort wo heute „Abmelden“
  steht. Das ist der einzige Ort für Konto-Aktionen.
- „Mitteilungen“ wird ein Abschnitt in den Einstellungen; der eigene
  Navigationseintrag entfällt.
- „Abmelden“ wandert ans Ende der Einstellungen.
- Der Hinweis „Eure Daten liegen in einer SQLite-Datei“ erscheint nur ganz unten
  auf der Einstellungsseite.
- Navigation danach: Einkauf, To-dos, Einkäufe (Buch), Änderungen
  (linksdrehender Pfeil), Admin. Zahnrad separat oben rechts.
- Seitenposition fixieren: Die Seite lässt sich über den Bildschirmbereich
  hinaus ziehen (v. a. iOS Rubber-Band). CSS-Thema (`overscroll-behavior`,
  `touch-action`, Layout ohne Body-Scroll), kein Datenbezug.
- To-do-Symbol in der Navigation: Checkboxen untereinander statt nebeneinander.
- Layout-/iPhone-Rendering für den Coding-Agent prüfbar machen: erst sinnvoll,
  wenn Playwright mit Device-Emulation dazukommt; bis dahin nicht einplanen.

# Funktionen

## Einstellungen

- Name des Nutzers.
- Assistant-Anfragen bekommen immer Kontext: Name und eigene Erinnerungszeit.

## Einkaufsliste

- Autocomplete aus der Kaufhistorie (häufigste und zuletzt gekaufte Namen).
  Schützt vor Schreibvarianten, die sonst die Prognose verwässern.
- Sortierbar per `position`.
- Abgehakte Artikel bleiben an ihrer Stelle und werden kontrastärmer
  dargestellt.
- Delimiter als Listeneinträge (fett, keine Checkbox). Der `#`-Button neben
  Löschen wandelt einen Artikel in einen Delimiter und wieder zurück; der Name
  bleibt erhalten.
- „Einkauf erledigt“ öffnet ein Formular: Datum (heute), Markt (Bullet-Liste,
  „woanders“), Gesamtpreis (optional). Verschiebt nur abgehakte Artikel in die
  Historie, entfernt leere Delimiter, eine Transaktion. Commit-Punkt für den
  Snapshot-Verlauf.

## To-dos

- Sortierbar.

## Einkäufe (eigene Seite, Buch-Symbol)

- Alle Einkäufe mit Datum, Markt, Preis und Artikeln.
- Markt und Gesamtpreis nachträglich änderbar.

## „Einkauf vorbereiten“

- Bewusster, KI-gestützter Prozess, gestartet über einen eigenen Button.
  Zwei Schritte.
- Schritt 1: fällige Produkte aus letztem Kauf plus durchschnittlichem Abstand
  vorschlagen. Unter etwa drei Käufen pro Produkt zurückhaltend sein.
- Schritt 2: nach Supermarkt-Bereichen sortieren (Delimiter für Obst/Gemüse,
  Konserven, Saucen, Süßes, Milchprodukte, Fleisch, TK, Reinigungsmittel …,
  darunter die Artikel).

## Änderungen

Motivation und Design: `docs/snapshots.md`.

- Umfang: nur die Einkaufsliste.
- Vor jedem Listen-Schreibzugriff den Zustand davor als Snapshot speichern
  (gleiche Transaktion).
- Gruppierung nach Akteur beim Anzeigen, nicht beim Schreiben.
- Diff per Mengen- und Reihenfolge-Vergleich, daraus die Zusammenfassung
  („Lars: + Äpfel, Bananen; Sortierung angepasst“).
- Wiederherstellen transaktional; sichert vorher den aktuellen Zustand.
- Akteur und Herkunft (`user` / `ai`) setzt der Server.
- Etwa die letzten 50 Snapshots behalten.
- „Einkauf erledigt“ löscht den Verlauf.
- Eigener Navigationseintrag (linksdrehender Pfeil): Änderungen, Akteur,
  KI-Kennzeichnung, Diff, Wiederherstellen.
- Danach die Pflicht-Bestätigung der KI-Aufrufe entfernen.

# Datenmodell

Motivation und verworfene Alternativen: `docs/data-model.md`.

```
list_entries(id, type 'item'|'delimiter', name, position, checked_at)
purchases(id, purchased_on, market, total_price_cents)
purchase_items(purchase_id, name, price_cents)
list_snapshots(id, snapshotted_at, actor, source 'user'|'ai', state_json)
todos / todo_history / user_settings              unverändert
```

- Namen: trimmen, Mehrfach-Whitespace zusammenfassen, case-insensitiv
  vergleichen; Anzeige in der getippten Form.
- Preise in Cent. `purchase_items.price_cents` bleibt vorerst nullable.
- Markt als Text; „woanders“ ist nur die Vorauswahl.
- Kein `shop_items`, kein `shopitem_history`, kein generisches Audit-Log.

# Reihenfolge

1. Datenmodell (`position`, Delimiter, `purchases`/`purchase_items`).
2. Name in den Einstellungen, danach Assistant-Kontext.
3. „Einkauf erledigt“ und Einkäufe-Seite.
4. Sortieren (Einkauf), To-dos sortieren, „Einkauf vorbereiten“.
5. Änderungen-Seite; danach die Pflicht-Bestätigung der KI-Aufrufe entfernen.
