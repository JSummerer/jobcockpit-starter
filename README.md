# Jobcockpit

Jobcockpit ist eine lokale Stellenverwaltung für eine Person. Du sammelst Stellen, prüfst Recherchevorschläge und hältst Notizen, Anschreiben und nächste Schritte fest. Beim ersten Start wird eine leere SQLite-Datenbank angelegt. Die Oberfläche ist deutschsprachig und verwendet für den Kalender die Zeitzone Europe/Berlin.

## Mit Docker starten

Voraussetzung ist Docker mit Docker Compose. Führe im geklonten Projektordner diesen Befehl aus.

```sh
docker compose up -d --build
```

Öffne [Jobcockpit auf diesem Computer](http://127.0.0.1:18766/). Wähle in **Heute** die Aktion **Erste Stelle erfassen**. Für den ersten Eintrag genügen Unternehmen und Stellentitel. Nach dem Speichern findest du den Eintrag unter **Stellen**.

Unter **Recherche** kannst du eigene CSV- oder JSON-Vorschläge laden, prüfen und einzeln übernehmen. Die beiden herunterladbaren Beispieldateien enthalten fiktive Angaben.

## Beenden und weiterarbeiten

Mit `docker compose stop` beendest du die App. Mit `docker compose start` öffnest du dieselbe Arbeitsumgebung wieder. Deine Einträge liegen im Docker-Volume `jobcockpit-starter_data` in der Datei `/data/cockpit.sqlite3`. Das Löschen des Volumes entfernt den gespeicherten Bestand.

Eine vollständige Kopie für deine Unterlagen erhältst du in **Datensicherung** über **SQLite-Sicherung herunterladen**. Bewahre diese Datei außerhalb des Projektordners auf. Die Oberfläche kann eine Sicherung zur Prüfung als separate Datenbank wiederherstellen.

Wenn du auf demselben Docker-Host eine zweite unabhängige Sammlung brauchst, klone das Projekt in einen weiteren Ordner. Lege dort vor dem ersten Start eine Datei namens `.env` mit einem eigenen Projektnamen und einem freien Port an. So kann die Datei aussehen.

```dotenv
COMPOSE_PROJECT_NAME=jobcockpit-zweite-sammlung
JOBCOCKPIT_PORT=18767
```

Führe die Compose-Befehle für diese Sammlung immer im zweiten Ordner aus. Sie verwendet dann ihr eigenes Volume und ist unter [Port 18767](http://127.0.0.1:18767/) erreichbar.

## Direkt mit Python starten

Für den Betrieb ohne Docker brauchst du Python ab 3.11 mit SQLite und Zeitzonendaten für Europe/Berlin. Führe im Projektordner diesen Befehl aus.

```sh
python3 cockpit.py --db data/cockpit.sqlite3 serve
```

Öffne [Jobcockpit auf Port 8765](http://127.0.0.1:8765/). Mit Strg+C beendest du den Server. Derselbe Befehl öffnet die vorhandene Datei wieder. Für eine andere Sammlung wählst du mit `--db` einen eigenen Dateipfad.

## Tests ausführen

Die Python-Tests verwenden synthetische Daten. Für die HTTP-Tests muss der Rechner lokale Verbindungen auf freien Ports zulassen.

```sh
python3 -B -m unittest discover -s tests -p 'test_*.py'
```
