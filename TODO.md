- Layout-/iPhone-Rendering für den Coding-Agent prüfbar machen: erst sinnvoll,
  wenn Playwright mit Device-Emulation dazukommt; bis dahin nicht einplanen.


- revisit initial auth seeding
  config: + initial admin mail
  then new users just get accepted by the admin

- Einkaufsliste: Favoriten Funktion 
  mit Sternschnuppen-symbol soll auf der liste ein Artikel markiert werden können. 
  Dann wird der Artiel in den Einstellungen des Benutzers auf eine 'Favoriten' Liste geschrieben.
  Die Favoriten lassen sich für den Agenten via Tool abfragen.
  

- Beim Einkaufen im Supermarkt hatte ich keinen Empfang.
  abhaken hat zu einer fehlermeldung geführt und wurde zurückgesetzt.
  Die Seite soll in der Lage sein, zeitweise auch ohne Internetverbindung zu funktionieren. 
  Ausstehende Änderungen werden dann gequeued, bis wieder internet da ist. 
  Hat sich in der Zwischenzeit etwas geändert entstehen möglicherweise konflikte.

  Dann ist eine Fehlermeldung und das verwerfen der lokalen queue akzeptabel.


- Test mit Backup 
  ich möchte sicherstellen, dass änderungen an der Anwendung mit der aktuellen, oder einer test Datenbank kompatibel sind.
  dazu möchte ich optional eine db im dev container bereitstellen können, die im build / test berücksichtigt wird - zumindest für ggf. notwendige schema änderungen oder datenmigration.

  um den prozess zu nutzen, möchte ich die aktuelle ci/cd pipeline (deploy.ps1) überarbeiten.
  build, test und deploy sollen voneinander getrennt werden. 

  test ruft ggf. build auf.
  deploy ruft build und test auf.
  
  gibt es eine konvention für die organisation der pipeline im repository?
  _ci/ o.ä.?