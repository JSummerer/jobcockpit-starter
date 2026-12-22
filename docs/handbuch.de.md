# Mit Jobcockpit arbeiten

[Erster Start mit Docker](../README.md) · [Datenformate](datenformate.de.md) · [Hilfe beim Start](../DOCKER.md#wenn-der-start-nicht-klappt)

Öffne **Heute**, um zu sehen, wo du aufgehört hast. Du kannst einen Termin verschieben, an einem Anschreiben weiterschreiben oder die letzte Suche fortsetzen. Auf schmalen Bildschirmen findest du die Navigation unter **Menü**.

| Was möchtest du tun? | Wo geht es weiter? |
| --- | --- |
| Eine Anzeige oder mehrere Zeilen aus einer Tabelle festhalten | [Stelle hinzufügen](#eine-stelle-festhalten) oder [Aus Tabelle übernehmen](#aus-einer-tabelle-übernehmen) |
| Stellen aussuchen und vergleichen | [Stellen](#suchen-und-eingrenzen) |
| Nachfragen und Fristen im Blick behalten | [Heute und Bewerbungsstand](#termine-und-bewerbungsstand) |
| Notizen und ein Anschreiben verfassen | [Schreiben und speichern](#schreiben-und-speichern) |
| Einen Fehler korrigieren oder Vorschläge prüfen | [Recherche](#recherche-prüfen) |
| Eine unklare Speicherung klären | [Eingaben sichern](#wenn-eine-speicherung-unklar-ist) |
| Mit den Stellen auf einen anderen Rechner umziehen | [Sicherung und Umzug](#sicherung-und-umzug) |
| Ohne Docker arbeiten | [Demo](#erst-ausprobieren) oder [eigene Sammlung mit Python](#eigene-stellen-behalten) |

## Eine Stelle festhalten

1. Klicke auf **Stelle hinzufügen**. Trage das Unternehmen und den Stellentitel ein. Über den Link zur Anzeige kannst du später die Originalseite wiederfinden.
2. Unter **Stellendetails** kannst du Ort, Arbeitszeit und Gehalt ergänzen. Unter **Meine Bewerbung** ist Platz für deine Notizen, deinen Status und einen nächsten Schritt.
3. Klicke auf **Stelle anlegen**. Meldet die App einen ähnlichen Eintrag, vergleiche die beiden Stellen, bevor du die zweite anlegst.

## Aus einer Tabelle übernehmen

Öffne **Stelle hinzufügen → Aus Tabelle übernehmen**. Kopiere in deiner Tabelle die gewünschten Zellen mit der Überschriftenzeile und füge sie ein. Du kannst es in der [Demo](#erst-ausprobieren) mit diesen erfundenen Angaben ausprobieren. Zwischen den Spalten steht jeweils ein Tabulator.

```text
Unternehmen	Stellentitel	Ort	Nächster Schritt
Beispielfirma Nord	Projektassistenz	Kiel	Arbeitszeit erfragen
Musterwerk Süd	Redaktion	Ulm	Anzeige noch einmal lesen
```

Wähle **Spalten zuordnen**. Prüfe, welche Spalte Unternehmen und welche Stellentitel enthält. Unnötige Spalten kannst du weglassen. Beginnt deine Auswahl gleich mit einer Stelle, entferne vor dem Zuordnen das Häkchen bei **Erste Zeile enthält Überschriften**.

Prüfe jede Zeile und lege die Stelle an oder überspringe sie. Wenn du das Formular verlässt, bleiben angelegte Stellen erhalten. Die noch offenen Zeilen verfallen. Kopiere bei großen Tabellen höchstens 1.000 Stellen auf einmal. Für ein eindeutiges Datum eignen sich `14.12.2026` oder `2026-12-14`.

## Suchen und eingrenzen

Unter **Stellen** durchsucht die Suche auch deine Notizen. Kombiniere bei Bedarf Filter wie **Ort** und **Arbeitszeit**. „Unklar“ bedeutet, dass Angaben fehlen oder sich nicht eindeutig zuordnen lassen. Den Wortlaut findest du in der Stelle.

- **Merken** legt die Stelle direkt auf die Merkliste. **Passt nicht** hält deine Entscheidung fest. Du kannst sie ändern. Dein Bewerbungsstatus bleibt dabei erhalten.
- **Vergleichen** lässt dich zwei oder drei Stellen auswählen. Mit **Vergleich öffnen** siehst du die Angaben nebeneinander. „Nicht dokumentiert“ kennzeichnet eine fehlende Angabe.
- **Sichtung fortsetzen** unter **Heute** bringt dich zur letzten Auswahl zurück. Dein Browser kann Suchbegriffe, Filter und die Leseposition speichern. Mit dem × bei dieser Auswahl entfernst du die gespeicherte Position.
- Falls eine [Prüfliste](datenformate.de.md#lokale-prüfliste) oder [Empfehlungen](datenformate.de.md#lokale-empfehlungen) hinterlegt sind, siehst du zusätzliche Filter. Ein Stern öffnet den Hinweis und die Quellen. Du entscheidest selbst, ob du die Stelle merken möchtest.

Mit **Strg+K** oder **⌘+K** öffnest du die Schnellsuche. Gib etwa „Teilzeit“ ein. Gibt es weitere Treffer, wähle **In Stellentexten und Notizen suchen**. Bei einem Treffer in den Notizen öffnet sich die Stelle dort. Anschreiben bleiben von der Suche ausgenommen. Du kannst auch nach einer Aktion wie „Stelle hinzufügen“ suchen.

## Termine und Bewerbungsstand

| Feld | Wann verwendest du es? |
| --- | --- |
| **Wiedervorlage** | Du möchtest an einem bestimmten Tag etwas erledigen. Schreibe unter **Nächster Schritt** auf, was zu tun ist. Klicke in **Heute** auf das Datum, um es zu verschieben. |
| **Bewerbungsfrist** | Der Arbeitgeber nennt eine Frist. Trage Datum, Quelle, Prüftag und Beleg zusammen ein. |
| **Beworben am** | Du hast die Bewerbung abgeschickt. Dieses Datum steuert die Anzeige der Bewerbung und ihrer Frist. Für einen geplanten Versand verwende die Wiedervorlage. |
| **Mein Status** | Du beschreibst mit eigenen Worten, wo du stehst. „Beworben“ allein trägt kein Versanddatum ein. |

Unter **Bewerbungsstand → Nach Bewerbungsdatum** findest du mit **Ohne Datum zur Wiedervorlage** und **Älteste zuerst** frühere Bewerbungen, bei denen du noch keinen festen Termin zum Nachfragen gesetzt hast.

## Schreiben und speichern

Öffne eine Stelle und wähle **Anschreiben**. Setze die Schreibmarke an die gewünschte Stelle oder markiere Text, den du ersetzen möchtest.

- **Eine Notiz übernehmen.** Markiere einen Ausschnitt in den eingeblendeten Notizen und wähle **Markierte Notiz einfügen**.
- **Ein früheres Anschreiben verwenden.** Öffne **Textbaustein einfügen** oder **Früheres Anschreiben einfügen**. Wähle unter **Frühere Anschreiben** eine Vorlage, prüfe die Vorschau und füge den Text ein. Kontrolliere vor dem Versand besonders Firmennamen und Anrede.
- **Einen Absatz wiederverwenden.** Markiere ihn im Anschreiben und wähle **Auswahl als neuen Baustein speichern**. Du kannst Bausteine nach Titel und Inhalt suchen. Spätere Änderungen am Baustein lassen eingefügte Texte unverändert.

Mit **Strg+Z** oder **⌘+Z** nimmst du einen Schreibschritt zurück. Notizen und Anschreiben haben je einen eigenen Verlauf, solange der Editor offen ist.

**Speichern**, **Strg+S** oder **⌘+S** speichert deine persönlichen Änderungen an dieser Stelle zusammen. Warte auf die Bestätigung. Unter **Heute → Weiterschreiben** kannst du den gespeicherten Entwurf fortsetzen. Den Versand erledigst du selbst.

**Sprache wechseln** kannst du über **English** bzw. **Deutsch** in der Navigation. Speichere vorher offene Eingaben und schließe Vorschauen ab. Der Wechsel lädt die Seite neu. Deine Texte und Quellen behalten ihren Wortlaut.

## Recherche prüfen

Zum Korrigieren einer Stelle wählst du **Stellendaten bearbeiten**. Begründe die Änderung. Wenn du die Anzeige selbst geprüft hast, kannst du den Link, den Prüftag und den Umfang der Prüfung dokumentieren. Eine allgemeine Info auf der Firmenwebsite kann für eine einzelne Stelle abweichen.

Unter **Recherche** kannst du Vorschläge im [CSV- oder JSON-Format](datenformate.de.md#recherchevorschläge) öffnen. Vergleiche die Vorschau mit den Quellen und prüfe mögliche Doppeleinträge. Erst vormerken, dann einzeln entscheiden. Nur übernommene Vorschläge ändern die Stellen. Deine eigenen Notizen, Texte und Entscheidungen bleiben getrennt.

## Wenn eine Speicherung unklar ist

1. **Lass den Tab offen.** Prüfe zuerst die Meldung. Manchmal war das Speichern erfolgreich und nur das anschließende Laden ist fehlgeschlagen.
2. Wenn angeboten, wähle **Eingabekopie herunterladen**. Die Datei enthält deine unverschlüsselten Eingaben. Bewahre sie privat auf. Du kannst daraus Text von Hand zurückkopieren.
3. Wähle **Gespeicherten Stand prüfen**, sofern verfügbar. Vergleiche die gespeicherten Angaben mit deinen Eingaben, bevor du etwas erneut speicherst oder anlegst.

**Zwei Fassungen desselben Textes?** Vergleiche beide. Bei Notizen, Anschreiben oder Bausteinen kannst du je nach Änderung **Beides behalten** wählen. Prüfe den zusammengefügten Text vor dem Speichern.

**Seite neu geladen oder Tab abgestürzt?** Wenn eine Kopie angeboten wird, wähle **Im Editor wiederherstellen**. Prüfe die letzten Wörter und speichere den Text. Bei einer eingefügten Tabelle kann der Browser nur die gerade bearbeitete Zeile zurückholen.

Der Browser legt offene Eingaben vorübergehend und unverschlüsselt im Tab ab. Nach dem Schließen des Tabs oder bei blockiertem Browserspeicher können sie fehlen. Speichere regelmäßig und nutze auf einem geteilten Rechner ein eigenes geschütztes Benutzerkonto.

## Sicherung und Umzug

Über **Datensicherung → SQLite-Sicherung herunterladen** erhältst du alle gespeicherten Tabellen einschließlich Entwürfen und Verlauf. Sichere offene Eingaben vorher. Der Downloadordner kann mit einem Cloud-Dienst synchronisiert sein. Wähle einen privaten Speicherort.

Kontrolliere unter **Lokaler Datenbestand** die Arbeitsdatei, die Kalenderzeitzone und den Programmstand. Prüfe vor dem Teilen eines Bildschirmfotos, ob Namen oder private Pfade sichtbar sind.

Die Wiederherstellung legt eine separate Kopie an. Deine aktuelle Datei bleibt geöffnet. Wie du die Kopie prüfst und auswählst, steht in der Anleitung [für Docker](../DOCKER.md#eine-sicherung-wiederherstellen) oder [für Python](datenformate.de.md#sicherung-und-wiederherstellung). Optionale Dateien mit den Endungen `.review-list.json` und `.recommendations.json` musst du gesondert sichern. Beim Umzug gehören sie neben die neue Arbeitsdatei und tragen deren vollständigen Namen mit der jeweiligen Endung.

## Erst ausprobieren

Für die folgenden Befehle auf macOS oder Linux brauchst du **Python ab 3.11** mit SQLite einschließlich `serialize()` und Zeitzonendaten für `Europe/Berlin`. Prüfe die Version mit `python3 --version`. Öffne das Terminal im entpackten Programmordner und starte eine Demo.

```sh
python3 -B tests/product_fixture.py
```

Öffne die Adresse aus dem Terminal. Die Demo zeigt erfundene Stellen an einem festen Kalendertag. Mit `--empty` startest du mit einer leeren Liste. **Strg+C beendet die Demo und löscht ihre Arbeitsdateien.** Trage dort nur Testdaten ein.

## Eigene Stellen behalten

Mit den [Voraussetzungen für Python](#erst-ausprobieren) kannst du auch ohne Docker eine dauerhafte Sammlung anlegen. Der folgende Befehl erzeugt im persönlichen Ordner eine neue Arbeitsdatei. Benutze ihn nur beim ersten Start.

```sh
python3 -B cockpit.py --db "$HOME/Jobcockpit/stellen.sqlite3" serve --mode new
```

Öffne [Jobcockpit auf Port 8765](http://127.0.0.1:8765/). Lass das Terminal während der Nutzung geöffnet. Mit **Strg+C** beendest du die App.

Für jeden weiteren Start verwendest du denselben Dateipfad mit `existing`. Fehlt die Datei, bricht der Start ab. Prüfe in diesem Fall den Pfad, bevor du eine neue Sammlung anlegst.

```sh
python3 -B cockpit.py --db "$HOME/Jobcockpit/stellen.sqlite3" serve --mode existing
```

Falls deine ältere Installation die Datei unter `data/cockpit.sqlite3` im bisherigen Programmordner abgelegt hat, gib hinter `--db` den vollständigen Pfad zu **dieser Datei** an. Sichere sie, bevor du den Programmordner wechselst.
