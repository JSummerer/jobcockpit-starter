# Eine saubere Quellkopie erstellen

Wenn du Programmdateien weitergeben möchtest, erstelle dafür eine neue Kopie in einem privaten, nicht synchronisierten Ordner. Wähle außerhalb des Projekts einen Zielnamen, den es noch nicht gibt.

```sh
python3 -B tools/source_release.py ../jobcockpit-pruefung
```

Das [Werkzeug](../tools/source_release.py) berücksichtigt nur ausdrücklich aufgeführte Dateien, einschließlich der fiktiven Beispiele und der [Anleitung für Agenten](../AGENTS.md). Es liest den aktuellen Arbeitsstand samt noch nicht eingecheckten Änderungen. Git-Verlauf, Einstellungen, Datenbanken, Sicherungen und Testergebnisse gehören nicht in die Kopie.

Die Datei `.gitignore` wird aus der Liste neu erzeugt. Wenn eine Quelldatei fehlt, ein Pfad verlinkt ist oder das Schreiben scheitert, gib die unvollständige Kopie nicht weiter.

## Vor der Weitergabe

1. **Inhalte prüfen.** Die Liste schützt nur die Dateiauswahl. Prüfe auch Kommentare, Texte, Beispiele, Tests und Links auf Namen, private Stellenangaben, lokale Pfade, interne Adressen und Zugangsdaten.
2. **Kopie testen.** Führe in der Kopie `python3 -B -m unittest discover -s tests` und bei Bedarf [die Browserprüfungen](development.md#tests-ausführen) mit erfundenen Daten aus. Bewahre Protokolle und Bildschirmfotos getrennt auf.
3. **Auswahl abgleichen.** Vergleiche bei einer Git-Veröffentlichung auch die vorgemerkten Dateien und die Historie des Zielzweigs. Eine neue Quellkopie bereinigt keine alten Commits. Veröffentliche nur den geprüften Stand. Das Werkzeug selbst lädt nichts hoch.

Bei einer neuen Programmdatei [alle Dateilisten](development.md#dateiauswahl-prüfen) und die dazugehörigen Tests anpassen. Prüfe die öffentliche Docker-Konfiguration und den deutschen Einstieg bei jeder Aktualisierung.
