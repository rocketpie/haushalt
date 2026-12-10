# On-Hold

- Layout-/iPhone-Rendering für den Coding-Agent prüfbar machen.
  Erst sinnvoll mit Playwright und Device-Emulation. Bis dahin nicht einplanen.

- Assistant-Tool-Calling: Favoriten, Kaufhistorie und ggf. To-dos als Tools
  statt als Vorab-Kontext. Voraussetzung für die Favoriten-Abfrage durch den
  Agenten. Mock-Provider und Tests berücksichtigen.

# TODO

- autocomplete only shows up after adding the item,
- is not working offline
the list of all known items should be relatively small. clients should pull it on app open into local cache,
server generates list on pull from history query

- einkaufsliste: Menge
  statt Milch oder Nudeln möchte ich auch 5x auswählen können. 
  auch für die berechnung der kauf-haüfigkeit ist dass wichtig zu wissen. gerade nudeln kaufen wir häufig bulk.
  legen wir dann in der history 5 rows an? oder können wir hier die menge auch nutzen?