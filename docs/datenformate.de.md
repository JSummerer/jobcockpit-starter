# Datenformate und Kommandozeile

[Projektübersicht](../README.md) · [Handbuch](handbuch.de.md) · [Docker](../DOCKER.md) · [Entwicklung](development.md)

| Was möchtest du tun? | Passender Weg |
| --- | --- |
| Bestehende Daten öffnen oder auf einen anderen Rechner mitnehmen | [Eine SQLite-Sicherung prüfen und als neue Arbeitskopie öffnen](#sicherung-und-wiederherstellung) |
| Einzelne Stellen oder Änderungen zur Prüfung vorlegen | [Recherchevorschläge als CSV oder JSON](#recherchevorschläge) |
| Recherche weitergeben oder persönliche Daten auswerten | [Exporte und ihre Grenzen](#exporte) |
| Eine ältere Stellentabelle einlesen | [Bestandsimport mit 26 Spalten](#bestandsimport-mit-26-spalten) |
| Eine Auswahl zur Durchsicht vorbereiten | [Lokale Prüfliste](#lokale-prüfliste) |
| Empfohlene Stellen mit einem Stern kennzeichnen | [Lokale Empfehlungen](#lokale-empfehlungen) |
| Frühere Markierungen übernehmen | [Sterne aus dem alten Viewer](#sterne-aus-dem-alten-viewer) |

**Nur die SQLite-Sicherung enthält alle gespeicherten Tabellen.** Prüfliste, Empfehlungen, lokale Browserdaten und noch offene Eingaben liegen außerhalb der Datenbank. Sichere sie bei Bedarf gesondert. Bewahre Arbeitsdateien, Kopien und Exporte privat auf. Jobcockpit verschlüsselt sie nicht.

## Arbeitsdatei wählen

Die Beispiele laufen im Projektordner mit Python ab 3.11. Ersetze Beispielpfade und IDs durch deine eigenen. Wähle für Ausgaben neue Dateinamen in bestehenden privaten Ordnern. Führe die Befehle einzeln aus und prüfe das Ergebnis, bevor du fortfährst.

Jeder Aufruf benötigt `--db PFAD` **vor** dem Unterbefehl. Ohne diese Angabe bricht die CLI vor dem Datenbankzugriff ab. `python3 cockpit.py --help` funktioniert ohne Datenbank. So legst du einen leeren Testbestand an.

```sh
python3 cockpit.py --db data/test.sqlite3 serve --mode new
```

Öffne im Browser [127.0.0.1:8765](http://127.0.0.1:8765/). Mit Strg+C beendest du den Server. Für einen späteren Start kannst du auch einen anderen freien Port wählen.

```sh
python3 cockpit.py --db data/test.sqlite3 serve --mode existing --port 8766
```

- `new` verlangt ein neues Ziel. `existing` schützt vor einer leeren Neuanlage bei einem Tippfehler. Der Standard `auto` kann eine fehlende Datei anlegen oder eine vorhandene öffnen. Die Modi gelten nur für `serve`.
- Ein ungültiger oder belegter Port verhindert den Start vor dem Öffnen oder Migrieren der Datenbank. Zulässig sind Ports von 1024 bis 65535.
- Prüfe unter **Datensicherung → Lokaler Datenbestand** Pfad, Kalenderzeitzone und Programmstand. Die 16-stellige Kennung stammt vom Serverstart. Vergleiche sie mit der Ausgabe von `python3 -B -c 'import cockpit; print(cockpit.application_build(cockpit.ROOT))'` im gewünschten Quellordner. Lade offene Tabs nach einem Wechsel neu.
- Nutze eine Arbeitsdatei und jeweils nur einen schreibenden Prozess. Beende den zugehörigen Server vor administrativen Schreibvorgängen. Sichere offene Eingaben vorher. Kopien entwickeln sich unabhängig voneinander.

Der native Server bindet an `127.0.0.1`. Nur im isolierten Container dient `--container-listener` der internen Erreichbarkeit. Veröffentliche den Port wie in [Compose](../compose.yaml) ausschließlich lokal. Der Server prüft den Host und weist API-Anfragen mit fremder Browserherkunft ab. Schreibanfragen benötigen die eigene Herkunft und den Sitzungsschlüssel. Für Sicherungen, CSV-Downloads und Rechercheexporte über die API ist ebenfalls ein aktueller Sitzungsschlüssel nötig. Nutze dafür die Schaltflächen in der App oder die entsprechenden Befehle der Kommandozeile.

Der Sitzungsschlüssel schützt vor Verwechslungen zwischen Sitzungen. Er ist keine Anmeldung. Andere Programme mit Zugriff auf den lokalen Server können den Bestand auslesen. Betreibe den Dienst nur auf einem vertrauenswürdigen Rechner. Gib ihn weder im Netzwerk noch über einen Tunnel frei.

## Sicherung und Wiederherstellung

Beende den zugehörigen Server. Lege vor dem ersten Öffnen eines älteren Bestands, einem Upgrade oder Gerätewechsel eine vollständige Sicherung an. Behalte das Original. Prüfe für den ersten Einsatz eine getrennte Arbeitskopie.

```sh
python3 cockpit.py --db data/original.sqlite3 inspect-db
python3 cockpit.py --db data/original.sqlite3 backup data/sicherung.sqlite3
python3 cockpit.py --db data/arbeit.sqlite3 restore data/sicherung.sqlite3
python3 cockpit.py --db data/arbeit.sqlite3 inspect-db
python3 cockpit.py --db data/arbeit.sqlite3 serve --mode existing
```

Bei `restore` bezeichnet **`--db` das neue Ziel**. Die Sicherung steht hinter dem Unterbefehl. Liegt schon eine Sicherung vor, beginne mit `restore`. Vergleiche nach dem Start neben Pfad und Anzahlen einige Stellen, Quellen und persönliche Texte. Bei Abweichungen stoppe den Server und prüfe die Dateiauswahl. Ein CSV-Import kann den Fehler verschärfen.

**Im Browser** erhältst du den gespeicherten Stand über „SQLite-Sicherung herunterladen“. Unter „Sicherung wiederherstellen“ kannst du eine Datei bis 10 MiB wählen und bestätigen. Größere Dateien brauchen die CLI. In der temporären Demo ist die Wiederherstellung gesperrt. Der Server legt nach Prüfung eine neue, inaktive Kopie neben der Arbeitsdatei an. Er zeigt Pfad, Anzahlen und den Prüfbefehl. Jeder erfolgreiche Versuch erzeugt eine eigene Kopie. Prüfe bei fehlender Bestätigung zuerst den Datenordner.

**Zum Wechsel** prüfst du die Kopie und sicherst den bisherigen Stand. Starte nativ die geprüfte Datei mit `serve --mode existing` und dem bisherigen Port. Für Docker behältst du das Compose-Projekt und sein Datenvolume bei. Setze in der lokalen `.env` den angezeigten Dateinamen für `JOBCOCKPIT_DB`, den bisherigen `JOBCOCKPIT_PORT` und `JOBCOCKPIT_DB_MODE=existing`. Behalte die Kalenderzeitzone und die übrigen Einstellungen bei. Befolge die [Docker-Anleitung](../DOCKER.md) für den Neustart.

### Was die Prüfung abdeckt

`inspect-db`, `backup`, `restore`, die CLI-Exporte, `check-proposal` und `preview-viewer-favorites` erwarten eine vorhandene gültige Quelle. Sie lesen Schema 1 oder 2 ohne Migration. `inspect-db` meldet Schema, Tabellenanzahlen und Migrationsbedarf, ohne Stellen oder persönliche Texte auszugeben.

Geprüft werden SQLite-Integrität, exaktes Tabellenschema, Fremdschlüssel, Zuordnung der persönlichen Zeilen, lesbare Nutzdaten, Pflichtfelder, Versionen und Metadaten. Für Vorschläge gelten auch die Kernfelder neuer Stellen, Quellenformate und die Zuordnung der Fristbelege. Historische Prüftage werden beim Restore nicht am heutigen Tag gemessen. Ungültige Nutzdaten stoppen die Kopie. Fehler aus der SQLite-Prüfung erscheinen ohne rohe Datenbankdiagnosen.

Die Prüfung ist eine Momentaufnahme. Gleiche Anzahlen belegen weder gleiche Inhalte noch Aktualität. Historische Formate können lesbar sein, obwohl ein offener Vorschlag vor der Annahme neu erstellt werden muss. Jobcockpit repariert, vereint oder aktiviert Sicherungen nicht automatisch.

### Migration und Rückkehr

Beim regulären schreibenden Öffnen von Schema 1 entsteht neben der Datenbank `backups/before-schema2-….sqlite3`. Erst danach legt Jobcockpit in einer Transaktion die leere Tabelle `snippets` an und setzt die Version auf 2. Die fünf bisherigen Tabellen bleiben erhalten. Scheitert die Sicherung, entfällt das Upgrade. Ein SQL-Fehler rollt die Migration zurück. Schema 2 braucht keine erneute Migration. Der [Bestandsimport](#bestandsimport-mit-26-spalten) hat eine eigene Reihenfolge.

Ein Restore von Schema 1 erzeugt zunächst wieder Schema 1. Im Beispiel wird erst beim Start die Arbeitskopie migriert. Nutze für einen Rückwechsel eine passende frühere Programmversion und Datenkopie. Ältere Programme können Tabellen oder persönliche Felder wie Entwürfe und Sichtung nicht kennen. Sichere vorher auch alle neueren Eingaben. Ein früherer Quellstand aus Git stellt keine Daten wieder her. Bewahre eine zusätzliche private Sicherung auf einem unabhängigen Speichermedium auf.

### Schutz vor Überschreiben

SQLite-Kopien einschließlich Vorsicherungen sowie `export-csv` und `export-research` werden im Zielordner zuerst als private `.backup-…`- oder `.export-…`-Datei vollständig geschrieben und geschlossen. Ein Hardlink macht die fertige Datei atomar unter dem Zielnamen sichtbar. Bereits vorhandene oder gleichzeitig angelegte Ziele bleiben erhalten. Fehlt die Hardlink-Unterstützung, bricht der Vorgang ab.

Bei Schreib- oder Kopierfehlern vor diesem Schritt erscheint kein neues endgültiges Ziel. Ein abrupter Abbruch kann temporäre Dateien hinterlassen. Scheitert nur deren Entfernung, kann trotz Fehlermeldung eine vollständige Zieldatei vorliegen. Prüfe sie vor einem weiteren Versuch. Dieser Schutz gilt weder bei Stromausfall noch für Browserdownloads oder Shell-Umleitungen.

## Identität und gespeicherte Daten

Die stabile Stellen-ID unterscheidet Groß- und Kleinschreibung. Erlaubt sind 1 bis 80 Zeichen nach `[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}`. Behalte die ID bei Änderungen bei. Manuell erfasste Stellen bekommen `LOCAL-` und 16 hexadezimale Zeichen. Arbeitgeber und Titel sind Pflicht, ein Anzeigenlink ist bei manueller Erfassung optional.

| SQLite-Tabelle | Inhalt und Grenzen |
| --- | --- |
| `jobs` | Recherche als JSON mit eigener `research_version` in der Ausgabe. |
| `personal` | `priority`, `application_status`, `notes`, `next_step`, `applied_on`, `followup_on`, optional `cover_letter_draft` sowie `favorite`, `declined` und die Herkunft `viewer_favorite`. Diese Angaben teilen sich die `personal_version`. |
| `proposals` | Stellen-ID, Basisversion, vorgeschlagene Änderungen, Quellen, Begründung, Zeitpunkte und Entscheidung. Die numerische Vorschlagsnummer ist von der Stellen-ID unabhängig. |
| `snippets` | Persönliche Textbausteine mit eigener ID und Version, Titel bis 120 und Text bis 10.000 Zeichen. |
| `imports` | Dateiname, SHA-256, Zeitpunkt und Zeilenzahlen des Bestandsimports. |
| `audit` | Aktionen und ausgewählte Änderungsdetails. Persönliche Speicherereignisse protokollieren keine Notiz- oder Entwurfstexte. Recherchekorrekturen können Begründungen und frühere Feldwerte enthalten. |

Bei übernommenen Änderungen dokumentiert `audit` ersetzte Recherchewerte außer Belegtext und Erfassungsdatum. Fehlende frühere Werte lassen sich aus dem aktuellen Stand nicht rekonstruieren.

Priorität und Bewerbungsstatus sind Freitext. Die Sichtung kennt „Offen“ (`undecided`), „Gemerkt“ (`saved`) und „Passt nicht“ (`pass`). Recherchevorschläge können weder persönliche Angaben noch Textbausteine ändern. Nach einer unklaren Speicherantwort zuerst „Gespeicherten Stand prüfen“ wählen, offene Eingaben behalten und abweichende Felder vergleichen. Eine bestätigte Speicherung und das erneute Laden der Ansicht können getrennt gelingen oder scheitern.

### Kalendertage und Belege

`JOBCOCKPIT_TIMEZONE` bestimmt den Kalendertag für Server und Quellenprüfung. Standard ist `Europe/Berlin`. Wähle für Server, CLI und optionale Recherchewerkzeuge dieselbe IANA-Zeitzone. `UTC` funktioniert auch ohne installierte Zeitzonendaten. Eine andere Sprache oder Zeitzone verschiebt keine gespeicherten Kalendertage.

- Verwende `YYYY-MM-DD` mit einem Jahr von 1000 bis 9999. Die Planung erkennt auch gültige persönliche Angaben in `DD.MM.YYYY`. Uneindeutiger Freitext bleibt erhalten. Nur ein eindeutiges Bewerbungsdatum bis heute oder „Passt nicht“ verschiebt die Arbeitgeberfrist in die gesonderte Gruppe. Der Status allein hat diese Wirkung nicht. Persönliche Wiedervorlagen bleiben unabhängig davon fällig.
- `added_on` ist der Aufnahmetag, `checked_on` der allgemeine Prüftag der Anzeige und `checked_at` der tatsächliche Prüftag einer Quelle. Neue Vorschläge dürfen dafür keine zukünftigen Tage angeben. Bewahre historische Prüftage. Fehlt der tatsächliche Tag, halte den Befund außerhalb der Vorschlagsdatei als ungeklärt fest. Import- und Exportzeit sagen nichts über die Verfügbarkeit einer Stelle aus.
- Eine Arbeitgeberfrist braucht zusammen `deadline_on`, `deadline_source_url`, `deadline_checked_on` und `deadline_note`. Im Vorschlag müssen Quelle und Prüftag exakt in **demselben** Quelleneintrag stehen. Die Frist selbst darf in der Zukunft liegen. Leere alle vier Felder zusammen, wenn du eine Frist per JSON oder manueller Korrektur entfernen willst.
- Für die Annahme zählt der Tag der Vormerkung. Neue Werte in `proposals.created_at` enthalten die lokale Zeit mit UTC-Abweichung oder `Z` bei Abweichung null. Historisches `+00:00` wird für diesen Zweck auf den damaligen Berliner Kalendertag umgerechnet. Dafür werden auch im UTC-Betrieb Berliner Zeitzonendaten benötigt. Die Umwandlung einer Neuanlage in eine Änderung erzeugt einen neuen Vorschlag im aktuellen Kalender.

## Exporte

```sh
python3 cockpit.py --db data/arbeit.sqlite3 export-research data/auswahl.json --id SYN-001 --id SYN-002
python3 cockpit.py --db data/arbeit.sqlite3 export-csv data/stellen.csv
python3 cockpit.py --db data/arbeit.sqlite3 export-json
```

| Befehl | Umfang |
| --- | --- |
| `export-research` | Recherchekontext mit ID, `research_version`, `base_fingerprint` und Recherche. Ausgenommen sind `fit`, `match_url`, `metadata_url`, `sources_url`, persönliche Felder und Versionen, Sterne, Entwürfe, Bausteine sowie die Tabellen `audit` und `proposals`. |
| `export-csv` | Die [26 Bestandsspalten](#bestandsimport-mit-26-spalten) einschließlich Notizen. Dieselbe Auswahl liefert „CSV herunterladen“. |
| `export-json` | Persönlicher Export je Stelle inklusive Recherche, Versionen, Sichtung, importierter Sterne und Entwurf. Die Ausgabe geht direkt ans Terminal oder die Standardausgabe. Shell-Umleitungen können vorhandene Dateien sogar vor dem Programmstart überschreiben. |

Alle drei prüfen die Quelldatenbank vor der Ausgabe. Sie eignen sich weder zur Teilrettung beschädigter Daten noch als Ersatz für eine Sicherung. **Prüfe vor der Weitergabe alle Texte und Links.** Auch das Feld `evidence` im Recherchekontext kann frühere Anzeigenlinks, Fristnotizen, Belege und Begründungen für Korrekturen enthalten.

Bei `export-research` wählst du mit jedem `--id` eine weitere Stelle aus. Der Export enthält sie einmal, sortiert und mit Auswahlvermerk `selection`. Unbekannte oder leere IDs verhindern die gesamte Ausgabe. **Ohne `--id` wird der gesamte Bestand exportiert.** Die lokale Prüfung liest stets die ganze Datenbank. Im Stellendetail erhältst du über „Recherchekontext herunterladen“ die einzelne Stelle.

Der Kontext liefert die Grundlage für Änderungen. Zum Einreichen brauchst du eine eigene Vorschlagsdatei. Hinweise zu delegierter Recherche stehen im [Agentenleitfaden](../AGENT_QUICKSTART.md). Der [optionale MCP-Adapter](research-tools.md) prüft Änderungen nur gegen eine exportierte Auswahl. Prüfe die fertige Datei erneut im Zielbestand.

## Recherchevorschläge

1. **Ausgangsstand wählen.** Für eine neue Stelle vergib eine neue stabile ID und `base_version` 0. Für eine Änderung übernimm ID und `research_version` als `base_version` aus dem aktuellen Recherchekontext. Jede ID darf in einer Datei einmal vorkommen und höchstens einen offenen Vorschlag haben.
2. **Befund vorbereiten.** Neue Stellen brauchen `employer`, `title`, `url` und `evidence`. Ändere nur belegte Felder. Bewahre Bedingungen wie „erst nach der Einarbeitung“ im Wortlaut. Eine geschlossene Anzeige gehört in `availability` oder `evidence`. Ohne tatsächlichen Prüftag bleibt der Befund offen.
3. **Vorschau vergleichen.** Unter „Recherche → Vorschläge importieren“ Datei auswählen oder Text einfügen. „Vorschau erstellen“ zeigt Änderungen, Belege und mögliche Dubletten, ohne zu schreiben. Der Browser akzeptiert 1 bis 100 Vorschläge und bis zu 1 MiB UTF-8 pro Eingabe.
4. **Vormerken und entscheiden.** „Vorschläge zur Prüfung speichern“ legt die Vorschläge gemeinsam ab. Erst die einzelne Übernahme ändert die Recherche oder legt eine Stelle mit leeren persönlichen Feldern an. Bei unterbrochener Bestätigung zuerst den gespeicherten Stand oder den Importstatus prüfen.

Die [Feldregeln](../job_fields.py) erlauben pro Recherchefeld bis zu 50.000 Zeichen ohne Nullzeichen. Verwende HTTP- oder HTTPS-Links mit Host und ohne Zugangsdaten. Begründung und jede Quellennotiz brauchen Text und dürfen je 10.000 Zeichen umfassen. Jobcockpit ruft keine Quellen ab. Eine Übernahme belegt weder die Richtigkeit noch die heutige Gültigkeit einer Aussage.

### Vorschläge als CSV

Die [CSV-Vorlage](../static/proposal.example.csv) enthält eine fiktive Neuanlage. Pro Stelle ist eine Zeile mit einer Quelle vorgesehen. Die Reihenfolge der Spalten ist frei. Trenne durch Kommas, setze Felder mit Kommas, Zeilenumbrüchen oder Anführungszeichen in doppelte Anführungszeichen und verdopple innere Anführungszeichen.

| Spalten | Regel |
| --- | --- |
| `id,base_version,source_url,checked_at,source_note,rationale` | Immer erforderlich. `source_note` nennt den Beleg, `rationale` erläutert Einordnung und Unsicherheit. |
| `base_fingerprint` | Für neue Stellen leer lassen. Bei Änderungen den exakten Wert aus demselben Export wie die Version kopieren. |
| `employer,title,url,evidence` | Für Neuanlagen erforderlich, bei Änderungen nach Bedarf. |
| `location,employment,requirements,hours,work_model,region,company_context,salary,availability` | Nur befüllen, wenn die Quelle die Angaben stützt. |
| `deadline_on,deadline_source_url,deadline_checked_on,deadline_note` | Nur gemeinsam angeben. Fristquelle und Prüftag müssen mit `source_url` und `checked_at` übereinstimmen. |

Leere optionale Zellen lassen Werte unverändert. Doppelte und fremde Spalten sind unzulässig. Der Fingerabdruck bindet die Änderung an ID, Version und exportierbare Recherche. Für mehrere Quellen pro Vorschlag eignet sich JSON 2.

### Vorschläge im JSON-Format

Die [JSON-Vorlage](../proposal.example.json) zeigt das aktuelle Format. Das äußere Objekt enthält genau `schema_version` mit der Zahl 2 und `proposals` als Liste. Jeder Eintrag enthält genau die folgenden Felder.

| Feld | Inhalt |
| --- | --- |
| `id`, `base_version` | Stellen-ID als Text und nichtnegative ganze Zahl für die Basisversion. |
| `base_fingerprint` | Für neue Stellen `""`, bei Änderungen der exakte Wert aus dem zugehörigen Rechercheexport. |
| `research` | Nichtleeres Objekt mit den gewünschten Recherchefeldern. Zusätzlich zu den CSV-Recherchefeldern sind `checked_on`, `added_on`, `fit`, `match_url`, `metadata_url` und `sources_url` möglich. |
| `sources` | 1 bis 20 Objekte mit genau `url`, `checked_at` und `note`. |
| `rationale` | Begründung mit Grenzen des Befunds. |

Ältere Dateien mit `schema_version` 1 enthalten dieselben Felder außer `base_fingerprint`. Sie bleiben lesbar. Bei Änderungen prüft diese Version nur ID und Versionsnummer. Das reicht bei abweichenden Datenkopien mit gleicher Versionsnummer nicht aus. Die Vorschau weist darauf hin. Die CLI nennt betroffene IDs unter `version_only_ids`. Bei einem Konflikt immer neu exportieren und die Inhalte vergleichen.

Lasse unbekannte Werte weg. Eine leere Zeichenfolge kann einen Wert löschen. Arbeitgeber und Titel dürfen nicht geleert werden. Bei bestehenden Stellen ist `added_on` geschützt. Doppelte JSON-Schlüssel, ungültige Unicode-Zeichen und Ganzzahlen außerhalb des sicheren Browserbereichs von −(2⁵³−1) bis 2⁵³−1 werden abgewiesen.

**Allgemeiner Prüftag.** Wenn du `checked_on` setzt, muss ein Eintrag in `sources` den Anzeigenlink der vorgeschlagenen Fassung und denselben Prüftag enthalten. Eine Änderung der Stellenangaben ohne erneute Bestätigung leert den bisherigen allgemeinen Prüftag und erhält ihn in `evidence`. Das gilt auch bei CSV-Vorschlägen. Eine reine Ergänzung des Belegtexts lässt den Prüftag stehen. Bestehende Belegtexte bleiben erhalten.

### JSON über die CLI prüfen und vormerken

```sh
python3 cockpit.py --db data/arbeit.sqlite3 check-proposal data/vorschlaege.json
```

Die Prüfung ändert weder die Datenbank noch offene Vorschläge. Das JSON-Ergebnis enthält IDs, Versionen, Hinweise und Konfliktcodes ohne persönliche Texte. Es ist eine Momentaufnahme (`read_only` und `snapshot_only` sind wahr, `sources_verified` ist falsch). Die Prüfung reserviert keine ID.

| Exitcode | Bedeutung für `check-proposal` |
| --- | --- |
| 0 | `ready_to_stage` ist wahr. Prüfe trotzdem `duplicate_ids` aus dem Bestand und `batch_duplicate_ids` innerhalb der Datei. |
| 2 | `ready_to_stage` ist falsch. Kläre `stale_base_version`, `pending_proposal_exists`, `invalid_provenance` oder Probleme mit `base_fingerprint` (fehlend, unerwartet oder abweichend). Vergleiche einen frischen Export und die Quellen. Erhöhe die Version nie auf Verdacht. |
| 1 | Eingabe oder Datenbank fehlt, ist ungültig oder überschreitet eine Eingabegrenze. |

Wenn du die Vorschläge vormerken möchtest, stoppe den Server und sichere zuerst die Arbeitsdatei.

```sh
python3 cockpit.py --db data/arbeit.sqlite3 backup data/vor-vorschlaegen.sqlite3
python3 cockpit.py --db data/arbeit.sqlite3 stage data/vorschlaege.json
```

`check-proposal` und `stage` akzeptieren 1 bis 100 JSON-Vorschläge bis 20 MiB. `stage` gibt die neuen `proposal_ids` zurück. Bei `stage` und `import-csv` liest die CLI höchstens 20 MiB plus ein Prüfbyte und verwendet dieselbe eingelesene Fassung weiter. `stage` prüft bekannte Konflikte vor dem Anlegen oder Migrieren einer Arbeitsdatei. Bei einer fehlenden Datei prüft es zunächst gegen einen leeren Bestand im Speicher. Erst danach kann es die Arbeitsdatei anlegen oder migrieren. Unter Schreibsperre prüft es erneut. Änderungen zwischen den Prüfungen können die Vormerkung noch verhindern. Die Vormerkung selbst erfolgt für die ganze Datei in einer Transaktion.

### Dubletten und Korrekturen

Jobcockpit warnt bei gleichem Anzeigenlink oder derselben Kombination aus Arbeitgeber und Titel. Beim Link zählen Host, Pfad und Abfrage. Der Vergleich ignoriert Protokoll, Fragment, abschließende Schrägstriche und Großschreibung des Hosts. Groß- und Kleinschreibung im Pfad bleiben relevant. Bei Arbeitgeber und Titel gleicht es Großschreibung und Leerraum an. Unterschiedliche Schreibweisen können unerkannt bleiben. Ein Treffer löst keine automatische Zusammenführung aus.

Die Browser-Vorschau vergleicht auch passende offene Vorschläge mit noch aktueller Basis. Die CLI meldet solche Ähnlichkeiten mit anderen offenen Dateien nicht. Dublettenhinweise allein verhindern keine Vormerkung. Beim Übernehmen zählen die dann gespeicherten Stellen. Die folgenden HTTP-Wege implementiert [cockpit.py](../cockpit.py).

- **Vormerken.** `POST /api/intake/preview` nimmt `format` und `text`. `POST /api/intake/stage` prüft zusätzlich den `preview_token` unter Schreibsperre. Er bindet Eingabe, Arbeitsdatei und Vergleich einschließlich `duplicate_versions`. Bei geänderter Recherche oder nach Serverneustart kann eine neue Vorschau nötig sein. Persönliche Änderungen allein entwerten sie nicht.
- **Getrennt speichern.** Bei einer Dublettenwarnung liefert HTTP 409 die `duplicates`. Für manuelle Anlage, Korrektur oder Annahme über `POST /api/resolve` bestätigt der Browser genau die aktuellen IDs in `confirmed_duplicates` und ihre Rechercheversionen in `confirmed_versions`. Ältere Clients mit reiner ID-Bestätigung erkennen Änderungen unter derselben ID nicht.
- **Dieselbe Stelle aktualisieren.** `POST /api/proposal-as-update` erhält die offene Vorschlagsnummer `id`, die vorgeschlagene `new_id`, die vorhandene `target_id`, deren Rechercheversion `version` und ausgewählte `fields`. Die Frist wird mit `deadline_on` als Gruppe gewählt. Nach erneuter Prüfung verwirft der Server die Neuanlage und merkt im selben Schritt die ausgewählten Originalangaben als Änderung vor. ID, Arbeitgeber, Titel, Anzeigenlink und Aufnahmetag der Zielstelle bleiben bestehen. Ein offener Zielvorschlag blockiert die Umwandlung. Die Antwort bestätigt `original_id`, `proposal_id`, `job_id`, `base_version` und `state` gleich `pending`. Erst die weitere Entscheidung übernimmt die Änderung.
- **Manuell korrigieren.** `POST /api/correct-research` nutzt `id`, Rechercheversion `version`, `patch` und `reason` mit 1 bis 2.000 Zeichen. Der Browser sendet `edit_id` für den späteren Abgleich. Im `patch` stehen geänderte Recherchefelder außer `evidence`, `checked_on` und `added_on`. Für den allgemeinen Prüftag muss die URL in `review` exakt dem Anzeigenlink nach der Korrektur entsprechen. Eine andere Quelle ergänzt den Beleg. Werden zugleich Stellendaten geändert, wird der allgemeine Prüftag ohne passende Prüfung geleert. Optional dokumentiert etwa `"review":{"url":"https://example.org/demo","checked_on":"2025-03-08"}` eine eigene Prüfung, auch mit leerem `patch`. Gleiche Werte ohne Prüfung ändern nichts. Frühere Belege und ersetzte Fristen bleiben im Belegtext, die Korrektur im Aktionsprotokoll. Prüfe danach, ob offene Vorschläge noch passen.

## Bestandsimport mit 26 Spalten

Verwende `import-csv` für die Übernahme eines Tabellenbestands. Für einzelne neue Befunde eignen sich [Recherchevorschläge](#recherchevorschläge). Der Bestandsimport ordnet ausschließlich nach ID zu. Er sucht keine Dubletten anhand von Link, Arbeitgeber oder Titel.

Die Datei braucht UTF-8 mit optionaler BOM, höchstens 20 MiB, mindestens eine Datenzeile und genau diese kommagetrennten Spalten in dieser Reihenfolge.

```text
id,employer,title,priority,location,employment,application_status,next_step,url,fit,requirements,hours,work_model,region,company_context,salary,availability,notes,applied_on,followup_on,checked_on,added_on,evidence,match_url,metadata_url,sources_url
```

Doppelte IDs, falsche Spaltenzahlen, fehlende Arbeitgeber oder Titel und andere ungültige Zeilen stoppen die gesamte Eingabe. Datumsfelder dieses Altformats können Freitext enthalten.

**Möglicher Textverlust.** Lies die CSV-Datei in der Tabellenkalkulation mit allen Spalten als Text ein. Beim Tabellenexport setzt Jobcockpit vor ein führendes `=`, `+`, `-`, `@`, Tabulator- oder Wagenrücklaufzeichen einen Apostroph. Der Bestandsimport entfernt einen solchen Apostroph auch dann, wenn er zum Originaltext gehörte. Aus `'=Beispiel` wird `=Beispiel`. Außerdem fehlen Entwürfe, Sichtung und Sterne, Textbausteine, strukturierte Fristen sowie die vollständige Quellen-, Vorschlags- und Aktionshistorie. **CSV ist keine vollständige Sicherung.**

### Erst vergleichen

```sh
python3 cockpit.py --db data/arbeit.sqlite3 import-csv data/bestand.csv --preview
```

Die Vorschau legt weder Datenbank noch Sicherung an und migriert nichts. Bei fehlender Zieldatei gelten alle IDs als neu. Prüfe deshalb zuerst den Pfad. Eine gültige Vorschau endet auch bei Konflikten mit Exitcode 0.

- **Neue IDs** übernehmen auch die sechs persönlichen CSV-Felder als Anfangswerte. Das belegt keine eigene Eingabe.
- **Bestehende IDs** behalten persönliche Felder, Entwürfe, Sichtung, Sterne und strukturierte Fristen. Die Vorschau zählt abweichende persönliche Zeilen in `ignored_personal_rows`. Die CLI meldet diese Zahl auch auf dem Fehlerkanal. Diese Unterschiede zählen nicht als Konflikt. Jede Abweichung in den Recherchespalten zählt, auch leere Werte, frühere Prüftage, andere Links oder geänderte Belege.
- **Fehlende IDs** bleiben erhalten. Die JSON-Vorschau enthält `new_ids`, `unchanged_ids` und je Konflikt ID, Rechercheversion und alle geänderten Werte als `current` und `incoming`. Diese Texte können privat sein. Halte sie aus öffentlichen Protokollen heraus.

### Genau einen Importweg wählen

Stoppe vorher den zugehörigen Server und sichere einen vorhandenen Bestand.

| Gewünschtes Ergebnis | Befehl |
| --- | --- |
| Nur bei konfliktfreiem Bestand importieren | `python3 cockpit.py --db data/arbeit.sqlite3 import-csv data/bestand.csv` |
| Neue IDs hinzufügen und Konfliktzeilen vollständig überspringen | `python3 cockpit.py --db data/arbeit.sqlite3 import-csv data/bestand.csv --keep-existing` |
| Alle geprüften Recherchekonflikte übernehmen | `python3 cockpit.py --db data/arbeit.sqlite3 import-csv data/bestand.csv --accept-preview TOKEN` |

Ersetze `TOKEN` durch den geprüften `preview_token`. Die Optionen schließen sich gegenseitig aus. `--keep-existing` meldet übersprungene Konflikte als `skipped`. **`--accept-preview` ersetzt auch manuelle Korrekturen und früher angenommene Recherchewerte**, einschließlich Belegtext und Erfassungsdatum, soweit die CSV abweicht.

Der Token bindet die Dateibytes, den Zielpfad und den gelesenen Recherchestand aller CSV-IDs samt Version und Fristfeldern. Persönliche Änderungen allein entwerten ihn nicht. Er ist kein Geheimnis. Prüfe bei jeder Abweichung die neue Vorschau, auch wenn ein Konflikt inzwischen entfallen ist. Übernimm einen neuen Token nie automatisch.

Bei gültigem Aufruf bedeutet Exitcode 0 Erfolg, 1 einen Eingabe-, Datenbank- oder Sicherungsfehler und 2 einen ungeklärten Konflikt oder veralteten Token. Bei 2 gibt die CLI ohne Rückfrage eine neue Vorschau auf der Standardausgabe aus. Sie übernimmt keine Zeilen und schreibt weder Importhistorie noch Schemaänderung. Werte Exitcode und JSON gemeinsam aus.

### Schreibschutz und Vorsicherung

Ohne neue oder geänderte Recherche entfällt der Schreibvorgang samt Historie, Vorsicherung und Migration. Vor dem Schreiben prüft Jobcockpit den Bestand unter SQLite-Schreibsperre erneut. Enthält er bereits Stellen oder hat er Schema 1, sichert eine eigene Leseverbindung den bisherigen Stand in `backups/before-import-….sqlite3`.

Eine nötige Migration erfolgt erst nach der Entscheidung in derselben Transaktion wie der gesamte Import. Hier genügt die Importvorsicherung. Ein Sicherungs- oder Schreibfehler verhindert die Übernahme. Eine fertige Vorsicherung kann nach einem späteren Fehler bestehen bleiben.

## Lokale Prüfliste

Lege für `data/arbeit.sqlite3` daneben die UTF-8-Datei `data/arbeit.sqlite3.review-list.json` an. Das folgende Beispiel setzt voraus, dass beide fiktiven IDs im Bestand vorhanden sind.

```json
{"label":"Zur Durchsicht","ids":["SYN-001","SYN-002"]}
```

Die reguläre Datei darf bis zu 64 KiB umfassen. Sie braucht genau `label` mit bis zu 160 druckbaren Zeichen und `ids` mit mindestens einer eindeutigen Stellen-ID. Leere Namen, doppelte oder unbekannte IDs, symbolische Links und ungültige Dateien führen dazu, dass die Liste beim Laden entfällt. Öffne sie unter „Stellen“ oder über `/#stellen/pruefliste`. Bei einem Umzug sichere die Datei separat und passe den Namen an die gewählte Arbeitskopie an.

## Lokale Empfehlungen

Lege die private UTF-8-Datei `data/arbeit.sqlite3.recommendations.json` neben die Arbeitsdatei `data/arbeit.sqlite3`. Der Rang bleibt in der Datei. In der Oberfläche öffnet der Stern die **Notizen**. Der Filter [Empfohlen](handbuch.de.md#suchen-und-eingrenzen) zeigt alle markierten Stellen.

```json
{
  "label": "Beispielrecherche",
  "jobs": {
    "SYN-001": {
      "employer": "Beispielfirma", "title": "IT-Trainer", "url": "https://example.org/jobs/1",
      "rank": 1, "note": "Unterrichtsbeispiel vorbereiten.", "sources": ["https://example.org/jobs/1"]
    }
  }
}
```

Die Datei darf bis zu 1 MiB umfassen. Verwende eine druckbare Bezeichnung mit bis zu 160 Zeichen, eindeutige positive ganzzahlige Ränge, nichtleere Hinweise und HTTP- oder HTTPS-Quellen. Ranglücken sind erlaubt. Stimmen ID, Unternehmen, Titel oder URL einer Stelle nicht mehr überein, entfällt ihre Empfehlung. Bei fehlerhaftem JSON oder doppelten Rängen entfällt die ganze Auswahl. Sichere die Datei separat. Zum Ausblenden genügt es, die Datei umzubenennen und die Seite neu zu laden. Die SQLite-Daten und die Prüfliste bleiben erhalten.

## Sterne aus dem alten Viewer

Falls du früher den Viewer mit dem lokalen Speicherschlüssel `job-viewer-favorites-v1` verwendet hast, öffne ihn im ursprünglichen Browserprofil unter derselben Adresse einschließlich Port. Kopiere den unveränderten Wert aus dem lokalen Speicher in eine neue private JSON-Datei. Ein fehlender Schlüssel belegt keine leere Merkliste. Behalte das Original.

Wer die Entwicklerkonsole des ursprünglichen Viewers verwendet, kann den folgenden Code prüfen. Er liest ausschließlich diesen Speicherschlüssel und lädt eine lokale JSON-Kopie herunter. Falls der Browser das Einfügen blockiert, bleibe beim manuellen Kopieren aus dem Speicher-Inspektor. Prüfe den privaten Downloadordner und bewahre frühere Sicherungen auf.

```js
(() => {
  const raw = localStorage.getItem('job-viewer-favorites-v1');
  if (raw === null) throw Error('Kein gespeicherter Schlüssel. Ursprüngliches Profil und Adresse prüfen.');
  const ids = JSON.parse(raw);
  if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string'))
    throw Error('Unerwartetes Format; nicht als leere Merkliste ersetzen.');
  const url = URL.createObjectURL(new Blob([raw], {type:'application/json'}));
  const a = document.createElement('a'); a.href = url;
  a.download = 'viewer-sterne-' + Date.now() + '.json'; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
})();
```

Die Datei enthält ein JSON-Array von höchstens 10.000 IDs und maximal 1 MiB, etwa `["SYN-001","SYN-002"]`. Die Vorschau ordnet nur identische IDs zu. Prüfe, ob sie aus demselben Bestand stammen, und vergleiche `matched_ids` und `unmatched_ids`. Doppelte IDs zählen einmal. Unbekannte Stellen werden nicht angelegt. Eine leere Liste entfernt keine Markierungen.

```sh
python3 cockpit.py --db data/arbeit.sqlite3 backup data/vor-sternen.sqlite3
python3 cockpit.py --db data/arbeit.sqlite3 preview-viewer-favorites data/sterne.json
```

Erzeuge erst nach der Prüfung bei gestopptem Server eine neue Kopie. Nur diese Kopie wird bei Bedarf migriert und um die historischen Markierungen ergänzt. Die Quelldatei bleibt unverändert. Bei einem Fehler kann die Kopie ohne abgeschlossenen Sternimport vorliegen. Aktiviere sie dann nicht.

```sh
python3 cockpit.py --db data/arbeit.sqlite3 copy-viewer-favorites data/sterne.json data/mit-sternen.sqlite3
python3 cockpit.py --db data/mit-sternen.sqlite3 inspect-db
python3 cockpit.py --db data/mit-sternen.sqlite3 serve --mode existing
```

„Historisch importierte Sterne“ zeigt die Herkunft. Ohne eigene Auswahl gilt der Stern als gemerkt. Eine ausdrückliche Abwahl hat auch beim erneuten Import Vorrang. Priorität, Status, Notizen und Entwürfe bleiben erhalten. Eine laufende Synchronisation findet nicht statt.
