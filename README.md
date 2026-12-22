# Jobcockpit

Welche Stellen kommen infrage? Wo steht noch eine Antwort aus? In Jobcockpit sammelst du Stellenanzeigen, vergleichst Arbeitsbedingungen und schreibst an deinen Bewerbungen. Unter **Heute** siehst du, was als Nächstes ansteht.

Die App läuft im Browser auf deinem eigenen Rechner. Sie startet auf Deutsch, braucht kein Konto und verschickt keine Bewerbungen.

**Du nutzt Jobcockpit schon?** [So aktualisierst du die App und behältst deine Sammlung.](DOCKER.md#jobcockpit-aktualisieren)

## Was du brauchst

- Einen eigenen Rechner mit Windows, macOS oder Linux und einen aktuellen Browser.
- [Docker Desktop mit Docker Compose](https://docs.docker.com/compose/install/). Installiere und starte es. Warte, bis Docker läuft. Unter Linux geht auch Docker Engine mit dem Compose-Plugin.
- Internet für den Download und den ersten Start. Danach kannst du deine Stellen offline bearbeiten.

Du brauchst keine Programmierkenntnisse. Die Befehle unten kannst du kopieren. Falls du schon Python ab 3.11 nutzt, gibt es auch einen [Start ohne Docker](docs/handbuch.de.md#eigene-stellen-behalten).

## Zum ersten Mal starten

1. [Jobcockpit als ZIP herunterladen](https://github.com/JSummerer/jobcockpit-starter/archive/refs/heads/main.zip) und entpacken. Öffne den Ordner, in dem die Datei `compose.yaml` liegt. Behalte diesen Ordner für spätere Starts.
2. Öffne dort ein **Terminal**. Das ist das Fenster, in das du den Befehl einfügst.
   - **Windows** · Klicke oben im Explorer in die Adresszeile, tippe `powershell` und drücke die Eingabetaste.
   - **Mac** · Öffne die App „Terminal“. Tippe `cd` und ein Leerzeichen, ziehe den entpackten Ordner ins Fenster und drücke die Eingabetaste.
   - **Linux** · Klicke im Ordner mit der rechten Maustaste auf eine freie Stelle und wähle „Im Terminal öffnen“.
3. Kopiere diese Zeile ins Terminal und drücke die Eingabetaste. Beim ersten Mal lädt Docker die benötigten Dateien.

   ```sh
   docker compose up -d --build
   ```

4. Sobald du wieder tippen kannst, öffne [Jobcockpit auf diesem Rechner](http://127.0.0.1:18766/). Speichere die Adresse als Lesezeichen.

## Deine erste Stelle

1. Wähle unter **Heute** die Schaltfläche **Erste Stelle erfassen**.
2. Trage **Unternehmen** und **Stellentitel** ein. Diese beiden Angaben reichen aus.
3. Optional kannst du **Meine Bewerbung** aufklappen. Möchtest du am Freitag nachfragen? Trage „Nachfragen“ als **Nächster Schritt** und Freitag als **Wiedervorlage** ein.
4. Klicke auf **Stelle anlegen**. Du findest den Eintrag unter **Stellen**. Am gewählten Tag erinnert dich **Heute** an deinen nächsten Schritt, wenn du die App öffnest.

Du hast schon eine Liste? Du kannst auch [Stellen aus einer Tabelle übernehmen](docs/handbuch.de.md#aus-einer-tabelle-übernehmen). Für die nächste Bewerbung kannst du [ein früheres Anschreiben als Vorlage verwenden](docs/handbuch.de.md#schreiben-und-speichern).

## Beenden und wieder öffnen

Speichere deine Änderungen vor dem Schließen. Nach einer Unterbrechung kann der Browser [offene Texte wiederherstellen](docs/handbuch.de.md#wenn-eine-speicherung-unklar-ist). Das Schließen des Browserfensters lässt die App weiterlaufen. Diese Befehle verwendest du im selben Ordner bei laufendem Docker.

| Was möchtest du tun? | Befehl |
| --- | --- |
| Jobcockpit beenden | `docker compose stop` |
| Später weiterarbeiten | `docker compose start`, dann [Jobcockpit öffnen](http://127.0.0.1:18766/) |

## Deine Daten sichern

Wähle **Datensicherung → SQLite-Sicherung herunterladen**. Die Datei enthält auch deine gespeicherten Notizen und Anschreiben. Bewahre sie privat und außerhalb des Programmordners auf, besonders vor einem Update. Eine CSV-Datei enthält nur einen Teil deiner Daten.

Docker speichert deine Sammlung getrennt vom Programm. **Lösche den Datenspeicher in Docker nicht.** Jobcockpit hat keine Anmeldung und verschlüsselt die Dateien nicht selbst. Gib die App nicht im Netzwerk frei. Wenn du eine verlinkte Anzeige öffnest, besuchst du die externe Website.

Teile bei Rückfragen nur erfundene Beispiele. Auch ein Bildschirmfoto kann Namen, Notizen oder private Ordnerpfade zeigen.

[Hilfe beim Start](DOCKER.md#wenn-der-start-nicht-klappt) · [Handbuch](docs/handbuch.de.md) · [Sicherung wiederherstellen](DOCKER.md#eine-sicherung-wiederherstellen) · [Entwicklung](docs/development.md) · [AGENTS.md](AGENTS.md)
