
# Anzeige
- mache aus der Seite 'Mitteilungen' einen bereich in die Einstellungen.
- Abmelden in die Einstellungen verschieben. 
- 'Eure daten liegen in einer SQLite-Datei' -> nur unten auf der Einstellungen seite anzeigen.
- einstellungen immer ganz rechts oben (da, wo jetzt abmelden steht) -> Zahnrad statt text. 

- layout / iphone rendering test möglichkeit für coding agent?

- seitenposition fixieren. 
  ich kann die ganze website über den bildschirmbereich hinaus verschieben. 
  immer nur while dragging, aber irritierend dennoch. 
  kann man die seite auf dem bildschirm fixieren?

- todo-symbol: checkboxen untereinander.


# Funktionen

- einstellungen: Name
- für die Assistant anfragen, inkludiere immer kontext für das LLM:
  name, meine erinnerungszeit

- die Listen sollten vom Nutzer sortierbar sein.

- den bestätigungsprozess für KI-aufrufe würde ich vereinfachen, und ein 'undo' ermöglichen.
  die KI-Änderung kann dann einfach direkt übernommen werden. 
  
  Stimmt etwas nicht? dann navigiere ich in der Menüleiste zur neuen undo seite (links drehender pfeil symbol)
  und sehe die letzten Änderungen, Nutzer, ob es KI war, und eine Möglichkeit zur Wiederherstellung.
  
  um es nicht zu detailliert zu machen, sollten alle einzelnen änderungen eines nutzers sinnvoll Zusammengefasst werden.
  also z.B.: ich füge 'Äpfel' hinzu, sortiere 'Brot' weiter nach oben, und füge 'Bananen' hinzu.
  in der History: Lars: + Äpfel, Bananen; Sortierung angepasst.

  Änderungen können nanürlich nur in umgekehrter Reihenfolge rückgängig gemacht werden.

  kann man dafür die db transaction logs selbst wiederverwenden? hat sqlite sowas?
  

- vor dem einkaufen möchte ich einen intelligenten 'Einkauf vorbereiten' Pozess starten.
  dazu möchte ich einen separaten knopf auf der seite.
  Der Prozess soll KI gestützt stattfinden.
  
  Schritt 1: Fällige Einkäufe prüfen.
  die historie der regelmäßig wiederkehrenden produkte mit der aktuellen Liste abgleichen.
  für fehlende Produkte schauen, wann der letzte einkauf stattfand, und wie lange es her ist. 
  wird das produkt z.B. im schnitt jede woche gekauft, und der letzte Einkauf ist eine woche her: vorschlagen.

  Schritt 2: Die Einkaufsliste sortieren, nach gängigen bereichen im Supermarkt.
  obst/gemüse, Nudeln und Konserven, Saucen, Süßes, Milchprodukte, Fleisch, TK, Reinigungsmittel etc. 
  dazu muss die Darstellung der Liste diese Kategorien hergeben. 

  Ich würde es einfach machen wollen. 
  Da es nur eine Darstellung, und für die Historie irrelevant ist, würde ich In der Liste zwei Objekttypen zulassen:
  items (checkboxen für produkte) und delimiter.
  die AI kann dann einfach sortieren: delimiter (Obst), item (Äpfel), item (Birnen), delimiter (Konserven), item (Kidneybohnen), ...
  zum anlegen von delimitern kann der nutzer ein item anlegen und zu einem delimiter umwandeln, indem er den '#' button links nebem dem löschen button drückt.
  delimiter werden fett gerduckt und haben keine checkbox.

- abgehakte items bleiben in der Liste an der stelle, wo sie waren. sie werden weniger kontrastreich dargestellt.
  nach dem Einkauf möchte ich einen 'Einkauf erledigt' Knopf drücken. 
  Erst dann werden (nur abgehakte) Sachen in die History verschoben.
  Leere sortierhilfen werden entfernt.
  dabei geht ein kleines menü auf:
    Datum (vorauswahl $heute)
    Markt (bullet liste, vorauswahl: 'woanders')
    Gesamtpreis (darf auch leer bleiben)

  einkäufe (datum, markt, preis, dinge) sind eine eigene tabelle und unabhängig von der history der items.

- einkäufe sollen über eine eigene Seite erreichbar sein (symbol: ein Buch)
  über diese seite kann ich auch nachträglich details (z.b.) Markt und Gesamtpreis anpassen.

# Datenmodell

- möglicherweise ergibt es sinn, vor diesen änderungen noch einmal das datenmodell zu überarbeiten
  - shopitem (id, name)
  - list-shopitems (id, item-id, type (item|delimiter))
  - shopitem-history (id, item-id, datum)
  - purchases (id, datum, markt, preis, text (name, name, name, ...))
  (todo's bleiben hier bewusst ausgeblendet)

  ggf. verbesserungsvorschlag?
  
