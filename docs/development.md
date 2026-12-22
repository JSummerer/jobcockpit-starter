# Jobcockpit weiterentwickeln

[Start](../README.md) · [Grundsätze](../PROJECT_CONSTITUTION.md) · [Agenten](../AGENTS.md) · [Quellkopie](sharing.md)

Der lokale Server [cockpit.py](../cockpit.py) öffnet eine SQLite-Datei und liefert die [Oberfläche](../static/index.html) samt Skripten aus. Es gibt keinen separaten Übersetzungsschritt. Alle Befehle hier laufen im Projektordner. Verwende ausschließlich fiktive Daten.

## Zuständigkeiten

| Aufgabe | Einstieg | Python-Test unter `tests/` |
| --- | --- | --- |
| Öffnen, prüfen, sichern, wiederherstellen | `connect`, `init`, `inspect_database`, `validate_backup`, `restore_uploaded_copy` | `test_input_boundaries`, `test_recovery`, `test_deployment` |
| Daten laden und Änderungen bestätigen | [workspace.js](../static/workspace.js), `Handler`, `workspace_snapshot` | `test_http`, `test_workflow_recovery` |
| Suchen, filtern, vergleichen | [collection.js](../static/collection.js), [finder.js](../static/finder.js), [job_catalog.py](../job_catalog.py) | `test_catalog` |
| Stellen erfassen und Spalten zuordnen | [capture.js](../static/capture.js), `create_manual`, [job_fields.py](../job_fields.py) | `test_activity`, `test_cockpit` |
| Planen und Bewerbungen anzeigen | [planning.js](../static/planning.js), [applications.js](../static/applications.js), `calendar_state` | `test_calendar` |
| Persönliche Angaben, Anschreiben und Bausteine | [personal.js](../static/personal.js), [writing.js](../static/writing.js), `save_personal`, `save_snippet` | `test_activity`, `test_http` |
| Recherche prüfen und übernehmen | [research.js](../static/research.js), `proposal_plan`, `intake_stage`, `resolve` | `test_intake`, `test_research_mcp` |
| Ältere Bestände importieren | `csv_import_preview`, `import_csv_file`, `import_csv` | `test_csv_guard` |

Deutsche Texte stehen im HTML und in den Aufrufen von `t`. [language.js](../static/language.js) wählt die Sprache und formatiert Datumsangaben. [english.js](../static/english.js) enthält die optionale Übersetzung. Gespeicherte Texte bleiben unverändert.

## Beispiel für eine Änderung

Beim Klick auf **Merken** ruft [app.js](../static/app.js) die Funktion `requestSelection` in [workspace.js](../static/workspace.js) auf. `POST /api/selection` erreicht `save_selection`. Die Feldregeln übersetzen die Auswahl in Markierungen. `update_personal_fields` prüft die persönliche Version und schreibt Änderung und Protokolleintrag zusammen.

Die Oberfläche prüft ID, Entscheidung und neue Version. Beim erneuten Laden leitet `personal_selection` die Anzeige aus dem gespeicherten Stand ab. Ein Versionskonflikt führt zu HTTP 409. Bei unklarer Antwort Eingaben behalten und zuerst den gespeicherten Stand prüfen. Die Rechercheversion bleibt unabhängig.

Änderungen an der Texteingabe betreffen auch die Wiederherstellung. [app.js](../static/app.js) verwaltet die offenen Eingaben im Tab, [personal.js](../static/personal.js) den Vergleich der Fassungen und [writing.js](../static/writing.js) den Schreibverlauf. Prüfe die betroffenen Fälle mit [editing_dom.cjs](../tests/editing_dom.cjs) und im Browser mit `--editing`. Für den Wechsel zwischen Tabellenzeilen gibt es `--leftover`.

## Tests ausführen

Python ab 3.11 mit SQLite und Zeitzonendaten genügt für den Server. HTTP-Tests brauchen freie lokale Ports, Dateirechtetests ein normales POSIX-Benutzerkonto ohne Root-Rechte. Die Tests erzeugen temporäre Arbeitsdateien.

```sh
PYTHONPATH=tests python3 -B -m unittest test_http test_activity
python3 -B -m unittest discover -s tests
```

Für die optionalen Oberflächentests kommt Node.js hinzu. Die erste Zeile prüft die Regeln ohne Zusatzpakete. Für die zweite brauchst du jsdom, für die dritte Playwright mit Chromium. Der Browserlauf startet eigene Server und prüft Programmkennung, ausgelieferte Dateien und Datenbankpfad.

```sh
node --test tests/planning.cjs tests/collection_place.cjs tests/*_rules.cjs
node --test tests/*_dom.cjs
node tests/product_browser.cjs --empty --table --leftover --writing --editing --international
```

<details>
<summary>Testwerkzeuge in einem getrennten Ordner installieren</summary>

Die folgenden Befehle für macOS und Linux laden Testpakete und einen Browser herunter. Die App selbst braucht sie nicht. Ohne `JOBCOCKPIT_MCP_SDK` entfällt der zusätzliche [MCP-Test](research-tools.md#tests).

```sh
tools="$HOME/.local/share/jobcockpit-tests"
npm install --prefix "$tools" --no-save jsdom@24.1.3 playwright@1.65.1 @modelcontextprotocol/sdk@1.29.0
export JSDOM_MODULE="$tools/node_modules/jsdom"
export PLAYWRIGHT_MODULE="$tools/node_modules/playwright"
export JOBCOCKPIT_MCP_SDK="$tools/node_modules/@modelcontextprotocol/sdk"
PLAYWRIGHT_SKIP_BROWSER_GC=1 "$tools/node_modules/.bin/playwright" install chromium
```

</details>

## Dateiauswahl prüfen

`RUNTIME_FILES` bestimmt die Programmkennung. Bei Änderungen `BACKEND_FILES`, `STATIC_FILES`, `EXAMPLE_FILES` und die Skriptreihenfolge im HTML prüfen. Gleiche die Listen mit [Dockerfile](../Dockerfile), [.dockerignore](../.dockerignore), [.gitignore](../.gitignore) und [Quellkopie](../tools/source_release.py) ab.

```sh
PYTHONPATH=tests python3 -B -m unittest test_deployment test_source_release
python3 -B -c 'import cockpit; print(cockpit.application_build(cockpit.ROOT))'
```

Vergleiche die Kennung nach dem Neustart des Testservers unter **Datensicherung → Programmstand**. Ein anderer Port allein garantiert keine eigene Docker-Sammlung. Nutze ein [eigenes Projekt](../DOCKER.md#eine-zweite-sammlung-anlegen).
