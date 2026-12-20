# Jobcockpit mit Docker

[Erster Start](README.md#zum-ersten-mal-starten) · [Handbuch](docs/handbuch.de.md) · [Ohne Docker starten](docs/handbuch.de.md#eigene-stellen-behalten)

## Wenn der Start nicht klappt

| Was siehst du? | Was hilft? |
| --- | --- |
| Der Befehl `docker` ist unbekannt. | [Docker Desktop](https://docs.docker.com/compose/install/) installieren und starten. Öffne das Terminal danach neu. Prüfe mit `docker compose version`, ob eine Versionsnummer erscheint. |
| Docker ist nicht erreichbar. | Warte, bis Docker Desktop vollständig läuft. Unter Linux muss der Docker-Dienst laufen. |
| `no configuration file provided` | Öffne das Terminal im entpackten Ordner mit `compose.yaml`. Manchmal liegt er eine Ebene tiefer. |
| Die Seite öffnet sich nicht. | Prüfe im selben Ordner mit `docker compose ps -a`, ob `app` läuft. Starte sie bei Bedarf mit `docker compose start`. Öffne [die lokale Adresse](http://127.0.0.1:18766/) auf demselben Rechner. |
| Der Port ist belegt. | Prüfe zuerst, ob Jobcockpit schon läuft. Für eine unabhängige Sammlung brauchst du [eigene Einstellungen](#eine-zweite-sammlung-anlegen). |
| Die Sammlung wirkt leer. | Trage vorerst nichts ein. Vergleiche unter **Datensicherung → Lokaler Datenbestand** die Arbeitsdatei mit dem bisherigen Pfad. Prüfe auch das Docker-Projekt und die Datei `.env`. |

Mit `docker compose logs --tail 20 app` siehst du die letzten Meldungen. Veröffentliche keine ungeprüften Protokolle, Bildschirmfotos, Exporte oder Sicherungen.

## Jobcockpit aktualisieren

1. **Bisherigen Stand sichern.** Speichere offene Eingaben. Lade unter **Datensicherung** eine SQLite-Sicherung herunter. Notiere den angezeigten Pfad der **Arbeitsdatei** und die Kalenderzeitzone. Schließe die alten Tabs.
2. **App anhalten.** Öffne das Terminal im bisherigen Ordner und führe `docker compose stop` aus. Behalte den Ordner, deine Sicherung und den Datenspeicher von Docker.
3. **Programm aktualisieren.** Bei einer ZIP-Installation [die neue Ausgabe herunterladen](https://github.com/JSummerer/jobcockpit-starter/archive/refs/heads/main.zip) und in einen neuen Ordner entpacken. Übernimm deine bisherige `.env`, falls vorhanden. Bei einer unveränderten Git-Installation auf `main` genügt im alten Ordner `git pull --ff-only`.
4. **Dieselbe Sammlung wählen.** Behalte Projektname, Port und Dateiname bei. Stand bisher etwa `/data/restored-….sqlite3` unter **Arbeitsdatei**, muss in der lokalen `.env` bei `JOBCOCKPIT_DB` der genaue Dateiname ohne `/data/` stehen. Das gilt auch, wenn du ihn früher nur einmal beim Start angegeben hast. Setze für einen vorhandenen Bestand `JOBCOCKPIT_DB_MODE=existing`, damit eine fehlende Datei den Start stoppt.
5. **Neue Version starten.** Führe im aktualisierten Ordner `docker compose up -d --build` aus und öffne [Jobcockpit](http://127.0.0.1:18766/) neu. Vergleiche Pfad, Stellen und Texte mit dem bisherigen Stand. Auch bei gleichem Dateipfad kann ein anderes Docker-Projekt eine andere Sammlung enthalten.

Bei Python ohne Docker liegt die Sammlung direkt in einer Datei. Falls sie noch im alten Programmordner liegt, behalte diesen unbedingt. Öffne die vorhandene Datei mit ihrem absoluten Pfad und [dem Startmodus `existing`](docs/handbuch.de.md#eigene-stellen-behalten).

## Wo die Daten liegen

Docker nennt den dauerhaften Datenspeicher „Volume“. Die Voreinstellungen sind Projekt `jobcockpit-starter`, Volume `jobcockpit-starter_data`, Arbeitsdatei `/data/cockpit.sqlite3`, Port `18766` und Kalender `Europe/Berlin`. Ein anderer Port allein öffnet **keine** getrennte Sammlung. `docker compose down -v` löscht das Volume samt Daten. Auch die Funktion zum Aufräumen von Volumes kann Daten löschen.

Eine lokale Textdatei namens `.env` neben `compose.yaml` kann die Voreinstellungen ändern. Achte darauf, dass der Name nicht auf `.txt` endet. Behalte bei jedem Start dasselbe Projekt, auch wenn du es über `-p` oder `--env-file` festgelegt hast. Beim ersten Start ist der Modus `auto` voreingestellt. Er öffnet die gewählte Datei oder legt eine neue an.

## Eine Sicherung wiederherstellen

1. Sichere den aktuellen Stand. Wähle unter **Datensicherung → Sicherung wiederherstellen** die SQLite-Datei aus und bestätige. Die App legt eine neue Kopie an. Deine aktuelle Datei bleibt geöffnet. Für Dateien über 10 MiB nutze die [Kommandozeile](docs/datenformate.de.md#sicherung-und-wiederherstellung).
2. Prüfe Pfad und Anzahlen. Den angezeigten Prüfbefehl kannst du im Ordner mit `compose.yaml` ausführen. Notiere den bisherigen Dateinamen für eine spätere Rückkehr.
3. Trage den neuen Dateinamen ohne `/data/` bei `JOBCOCKPIT_DB` und `existing` bei `JOBCOCKPIT_DB_MODE` in die bisherige `.env` ein. Lege sie bei Bedarf an. Lass den Projektnamen unverändert. Starte mit `docker compose up -d app` und lade die Seite neu.
4. Vergleiche unter **Datensicherung** den Pfad und prüfe einige Einträge. Zur Rückkehr wählst du den früheren Dateinamen und startest genauso neu. Die beiden Kopien entwickeln sich unabhängig. Sichere neue Eingaben vor dem Wechsel.

Optionale Prüflisten und Empfehlungen liegen separat. [Beim Umzug](docs/handbuch.de.md#sicherung-und-umzug) müssen sie zur gewählten Arbeitsdatei passen.

## Eine zweite Sammlung anlegen

Entpacke das Programm in einen weiteren Ordner. Lege dort vor dem ersten Start eine eigene `.env` mit einem unbenutzten Projektnamen und einem freien Port an.

```dotenv
COMPOSE_PROJECT_NAME=jobcockpit-zweite-sammlung
JOBCOCKPIT_PORT=18767
```

Führe in diesem Ordner `docker compose up -d --build` aus. Öffne [die zweite Sammlung](http://127.0.0.1:18767/). Die erste behält ihren Projektordner und ihren eigenen Datenspeicher.

## Nur auf dem eigenen Rechner betreiben

Verwende eine aktuelle Docker-Version. Bei [Docker Engine vor Version 28](https://docs.docker.com/engine/network/port-publishing/) konnten andere Geräte im selben lokalen Netz unter Umständen auch an den eigenen Rechner gebundene Ports erreichen. Behalte die Bindung an `127.0.0.1` und innen wie außen dieselbe Portnummer bei. Keine Freigabe über Tunnel, Proxy oder Host-Netzwerk.

Der Container läuft ohne Root-Rechte. Nur das Datenvolume ist für die App beschreibbar. `--container-listener` ist für den isolierten Container vorgesehen. Beim [direkten Start mit Python](docs/handbuch.de.md#eigene-stellen-behalten) lässt du diese Option weg.
