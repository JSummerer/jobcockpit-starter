# Eine Rechercheauswahl mit einem MCP-Client prüfen

Für die normale Nutzung genügt die [Recherche im Browser](handbuch.de.md#recherche-prüfen). Der optionale [Adapter](../tools/research_mcp.py) für das Model Context Protocol (MCP) liest einmal eine ausdrücklich ausgewählte Exportdatei. Er startet separat, öffnet keine Datenbank, ruft keine Webseiten ab und speichert keine Änderungen.

## Auswahl vorbereiten

Verwende diesen Weg nur mit Erlaubnis für die betreffende Sammlung und den vorgesehenen Client. Ersetze die Beispielpfade und IDs. Der Zielordner muss bereits existieren, die Zieldatei muss neu sein.

```sh
python3 -B cockpit.py --db /pfad/arbeit.sqlite3 export-research /pfad/auswahl.json --id SYN-001 --id SYN-002
```

Der Export prüft die ganze Datenbank und schreibt nur die ausgewählten Stellen in die Datei. Der Adapter akzeptiert keine Gesamtexporte. **Prüfe vor der Freigabe den vollständigen Inhalt**, einschließlich früherer Belege und Links mit Parametern. Ein Client kann alle ausgewählten Texte lesen, speichern oder an einen Modelldienst senden. Verwende nur einen dafür freigegebenen Client und lass Rückfragen zur Werkzeugnutzung aktiviert.

## Client verbinden

Der Client startet einen lokalen Prozess und kommuniziert über dessen Standardein- und -ausgabe. Ersetze die absoluten Pfade und verwende die unter **Datensicherung** angezeigte Zeitzone. Das konkrete Konfigurationsformat hängt vom Client ab.

```json
{
  "command": "python3",
  "args": ["-B", "/pfad/jobcockpit/tools/research_mcp.py", "--snapshot", "/pfad/auswahl.json"],
  "env": {"JOBCOCKPIT_TIMEZONE": "Europe/Berlin"}
}
```

| Werkzeug | Funktion |
| --- | --- |
| `search_research` | `{}` listet die Auswahl. `{"query":"Teilzeit","offset":0}` durchsucht IDs und Recherche. Pro Seite erscheinen bis zu 20 Treffer. |
| `read_research` | `{"id":"SYN-001"}` liefert Felder, Version und Fingerabdruck. Der Exportzeitpunkt ist kein Prüftag. |
| `preview_update` | Vergleicht einen Änderungsvorschlag für eine Stelle samt Quelle mit dem Export. Übernimm `research_version` als `base_version` und kopiere den exakten `base_fingerprint`. |

Der Adapter arbeitet bis zum Beenden mit derselben Auswahl. Für einen neuen Stand brauchst du einen neuen Export und eine neue Sitzung. Das Beenden entfernt weder die Datei noch einen möglichen Verlauf im Client.

## Vorschlag prüfen

Nur falls sich etwas ändert, enthält `proposal_document` einen [JSON-Vorschlag](datenformate.de.md#vorschläge-im-json-format). Kopiere allein dieses Objekt in **Recherche → Vorschläge importieren → Text einfügen** und wähle JSON. Prüfe im aktuellen Bestand die Vorschau, Quellen und mögliche Doppeleinträge. Der Fingerabdruck vergleicht den Ausgangsstand. Er bestätigt weder die Herkunft der Datei noch die Richtigkeit der Angaben.

## Tests

Der Adapter unterstützt die Initialisierung, `ping`, Werkzeugliste und Aufrufe über `stdio` für die Protokollversion `2025-11-25`. Die Grenzen betragen 20 MiB pro Auswahl, 1 MiB pro Nachrichtenzeile und 60 Aufrufe pro Sekunde.

```sh
PYTHONPATH=tests python3 -B -m unittest -v test_research_mcp
```

Der zusätzliche Test mit dem Node-SDK läuft bei gesetztem `JOBCOCKPIT_MCP_SDK`. Siehe [Testwerkzeuge](development.md#tests-ausführen).
