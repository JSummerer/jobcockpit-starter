"""Fresh loopback-only browser fixture. Never accepts an existing database or port."""
from datetime import date
import csv
import io
import json
from pathlib import Path
import secrets
import sys
import tempfile

import collection_demo
import cockpit
import sample_jobs


class FixtureHandler(cockpit.Handler):
    def log_request(self, code='-', size='-'):
        if code != 200:
            super().log_request(code, size)


def prepare(db, scenario):
    if scenario == 'english':
        sample_jobs.prepare(db)
        return
    if scenario == 'empty':
        cockpit.init(db)
        return
    rows = collection_demo.make_rows()
    if scenario == 'quiet':
        rows = rows[:5]
    for row in rows:
        for key in cockpit.PERSONAL:
            row[key] = ''
    rows[0].update(work_model='Hybrid · drei Tage pro Woche im Büro', requirements='Moderation und Projektleitung. Workshop auf Deutsch.',
                   next_step='Projektbeispiel für das Anschreiben auswählen', followup_on='2026-12-14',
                   notes='Gestaltungsspielraum im kleinen Team. Präsenz mit der Bahn machbar?', priority='A',
                   application_status='Anschreiben begonnen')
    rows[1].update(work_model='Hybrid erst nach der Einarbeitung, bis dahin vor Ort',
                   next_step='Nach dem Stand der Bewerbung fragen', applied_on='2026-12-10', followup_on='2026-12-15',
                   notes='Die Lernwerkstatt passt zu meinem Schwerpunkt.', application_status='Antwort ausstehend')
    if scenario == 'quiet':
        for row in rows:
            row.update(next_step='', followup_on='')
    else:
        rows[2].update(next_step='Ansprechpartnerin erfragen', application_status='Gesammelt', followup_on='2026-12-11')
        rows[3].update(next_step='Rückruf vorbereiten', followup_on='2026-12-16', priority='Januar')
        rows[4].update(next_step='Forschungsanteil klären')
        rows[5].update(next_step='Rahmenbedingungen sammeln', followup_on='nach Weihnachten')
        rows[6].update(application_status='Gesammelt', next_step='Vorstellung vorbereiten', followup_on='2026-12-14')
        rows[7].update(next_step='Dankschreiben verfassen', application_status='Gespräch geführt', followup_on='2026-12-17')
        rows[8].update(application_status='Mich informieren')
        for n, row in enumerate(rows[9:], 10):
            row['work_model'] = 'Hybrid'
            if n % 23 == 0:
                row.update(application_status='Gesammelt')
        rows[82].update(work_model='Hybrid · drei Tage pro Woche im Büro', location='Mainz', hours='32 Stunden')
        rows[83].update(work_model='Hybrid erst nach der Einarbeitung, bis dahin vor Ort', location='Mainz', hours='32 Stunden')
    content = io.StringIO(newline='')
    writer = csv.DictWriter(content, fieldnames=cockpit.FIELDS)
    writer.writeheader()
    writer.writerows(rows)
    cockpit.import_csv(db, content.getvalue().encode(), 'synthetische-sammlung.csv')
    first = cockpit.jobs(db)[0]
    cockpit.save_personal(db, first['id'], first['personal'], 1, 'Guten Tag,\n\nmein Projekt zeigt, wie ich Teams begleite.\n\nViele Grüße', favorite=True)
    if scenario == 'quiet':
        return
    collection_demo.add_workspace_examples(db)
    cockpit.save_selection(db, {'id': 'SYN-007', 'version': 1, 'decision': 'pass'})
    for num in (1, 2, 7):
        cockpit.correct_research(db, rows[num-1]['id'], 1, {
            'deadline_on': '2026-12-16', 'deadline_source_url': rows[num-1]['url']+'#frist',
            'deadline_checked_on': '2026-12-10', 'deadline_note': 'Eingang bis 18 Uhr über das Bewerbungsportal.',
        }, 'Synthetische Frist aus der Anzeige')
    cockpit.stage(db, {'schema_version': 1, 'proposals': [
        {'id': 'NEU-82', 'base_version': 0, 'research': {
            'title': rows[0]['title'], 'employer': rows[0]['employer'], 'location': 'Frankfurt am Main',
            'url': rows[0]['url'], 'work_model': 'Hybrid nur nach sechs Monaten Einarbeitung.',
            'evidence': 'Ab dem siebten Monat ist ein Tag pro Woche im Homeoffice möglich.'},
         'sources': [{'url': rows[0]['url'], 'checked_at': '2026-12-11', 'note': 'Arbeitsort im Abschnitt „Benefits“.'}],
         'rationale': 'Neue Anzeige oder geänderte Konditionen? Referenznummer fehlt.'},
        {'id': rows[1]['id'], 'base_version': 2, 'research': {'work_model': 'Hybrid nach sechs Monaten, dann ein Tag pro Woche mobil.'},
         'sources': [{'url': rows[1]['url'], 'checked_at': '2026-12-11', 'note': 'Ein Tag mobil nach sechs Monaten.'}],
         'rationale': 'Präsenz während der Einarbeitung konkretisiert. Nur Arbeitsmodell geprüft.'}
    ]})


def serve(directory, scenario, *, interactive=False):
    target = directory / 'fictional.sqlite3'
    target.touch(mode=0o600, exist_ok=False)
    calendar = directory / 'day'
    with calendar.open('x') as out:
        out.write('2026-12-14')
    cockpit.calendar_today = lambda: date.fromisoformat(calendar.read_text())
    cockpit.now = lambda: calendar.read_text()+'T08:30:00+00:00'
    db = cockpit.connect(target)
    prepare(db, scenario)
    if scenario == 'busy':
        ids = [row['id'] for row in cockpit.jobs(db)[:450]]
        with (directory / (target.name+'.review-list.json')).open('x') as out:
            json.dump({'label': 'Prüfliste Dezember', 'ids': ids}, out)
    with cockpit.HTTPServer(('127.0.0.1', 0), FixtureHandler) as server:
        server.temporary_demo = interactive or scenario == 'english'
        server.db = db
        server.application_build = cockpit.application_build(cockpit.ROOT)
        server.token = secrets.token_urlsafe(32)
        server.active_database = cockpit.describe_workspace(server.db)
        server.container_listener = False
        server.expected_host = f'127.0.0.1:{server.server_port}'
        if interactive and scenario == 'english':
            print(f'Job Cockpit · Demo · Monday 14 December 2026 · {server.application_build}\n'
                  'Use fictional data only. The job links point to fictional sites.\n'
                  'Press Ctrl+C to stop the server and delete the temporary workspace.\n'
                  f'http://{server.expected_host}/?lang=en', flush=True)
        elif interactive:
            print(f'Jobcockpit · Demo · 2026-12-14 · {server.application_build}\n'
                  'Nur erfundene Daten verwenden. Strg+C beendet und löscht die Demo.\n'
                  f'http://{server.expected_host}/', flush=True)
        else:
            print(json.dumps({'base': 'http://'+server.expected_host, 'build': server.application_build,
                              'assets': {url: entry[0] for url, entry in cockpit.STATIC_FILES.items()}}), flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            db.close()


def main(args):
    if args in ([], ['--quiet'], ['--empty'], ['--english']):
        with tempfile.TemporaryDirectory(prefix='jobcockpit-demo-') as folder:
            serve(Path(folder).resolve(), args[0][2:] if args else 'busy', interactive=True)
    elif len(args) == 2 and args[1] in ('empty', 'quiet', 'busy', 'english'):
        serve(Path(args[0]).resolve(), args[1])
    else:
        sys.exit('Usage: python3 tests/product_fixture.py [--quiet | --empty | --english | '
                 'new_empty_directory busy|quiet|empty|english]')


if __name__ == '__main__':
    main(sys.argv[1:])
