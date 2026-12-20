#!/usr/bin/env python3
"""Create a new standalone collection preview with 488 fictional jobs."""

import argparse
import csv
from datetime import timedelta
import io
import os
from pathlib import Path
import random
import sys


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import cockpit


# The first screen mixes different conditions and personal stages on purpose.
FIRST_JOBS = (
    ('Mainbogen Digital', 'Referent:in Digitale Transformation', 'Frankfurt am Main', 'Hybrid', '32–40 Std./Woche', 'A', 'Bewerbung vorbereiten'),
    ('Lernraum Rhein-Main gGmbH', 'Projektkoordination für digitale Weiterbildung', 'Offenbach am Main', 'Hybrid', '30 Std./Woche', 'A', 'Vertieft prüfen'),
    ('Kollektiv Klarwerk', 'UX Researcher (m/w/d)', 'Berlin', 'Remote innerhalb Deutschlands', '', 'B', 'Gesammelt'),
    ('Nordwiese Energiegenossenschaft', 'Service Designer:in für die kommunale Energiewende', 'Hamburg', 'Vor Ort', '36 Std./Woche', '', 'Beworben'),
    ('Forschungsverbund Rheinbogen für interdisziplinäre Arbeits- und Organisationsgestaltung', 'Wissenschaftliche Mitarbeit im Verbundprojekt „Digitale Arbeitswelten und berufsbegleitendes Lernen“', 'Darmstadt', 'Mobiles Arbeiten vermutlich möglich; Anzahl der Präsenztage und Regelung für die Einarbeitung sind in der Anzeige nicht angegeben', '50–75 %', 'B', 'Rückmeldung ausstehend'),
    ('Mosaik Verwaltungsdigitalisierung', 'Product Owner Bürgerdienste', 'Wiesbaden', '', 'Vollzeit', '', ''),
    ('Havelnetz Studio', 'Werkstudent:in Learning Experience', '', 'Remote innerhalb Deutschlands', '16–20 Std./Woche', 'C', 'Gesammelt'),
    ('Südlicht Therapieverbund', 'Projektleitung Gesundheitskommunikation', 'München', 'Hybrid', '', 'Nach Gespräch', 'Interview vereinbart'),
    ('Lehrwerk Kontur', 'Instructional Designer / E-Learning-Autor:in', 'Frankfurt am Main', 'Hybrid', '24 Std./Woche', 'B', 'Vertieft prüfen'),
    ('Westbogen Mobilität', 'Projektmanager:in Nachhaltige Mobilität', 'Köln', 'Hybrid', '39 Std./Woche', '', 'Abgesagt'),
    ('Wendepunkt Bildung e. V.', 'Programmleitung Berufliche Orientierung', 'Leipzig', 'Vor Ort', '32 Std./Woche', 'A', 'Bewerbung vorbereiten'),
    ('Kontextfabrik', 'Business Analyst Öffentliche Verwaltung', 'Frankfurt am Main', 'Hybrid', '40 Std./Woche', 'C', 'Später prüfen'),
)

ROLES = (
    'Projektkoordination Digitale Bildung', 'Learning Experience Designer',
    'Referent:in Personalentwicklung', 'Research Operations Specialist',
    'Projektmanager:in Digitalisierung', 'Wissenschaftliche Mitarbeit Arbeitsforschung',
    'Consultant Change Management', 'Product Owner Lernplattform',
    'Redakteur:in Wissensmanagement', 'Service Designer:in', 'UX Researcher',
    'Projektleitung Fachkräftesicherung', 'Berater:in Öffentliche Verwaltung',
    'Junior Product Manager', 'Koordination Weiterbildung und Qualitätssicherung',
    'Spezialist:in Organisationsentwicklung', 'Datenanalyst:in Bildungsmonitoring',
    'Werkstudent:in User Research', 'IT-Projektassistenz',
)
SPECIALTIES = ('', '', ' · Erwachsenenbildung', ' · Öffentlicher Sektor', ' · Gesundheit',
               ' · Energie und Mobilität', ' · Digitale Teilhabe', ' · Hochschulbildung')
EMPLOYER_NAMES = ('Auenblick', 'Birkenhain', 'Eckpunkt', 'Fernufer', 'Gleisgrün', 'Havelbogen',
                  'Kieselwerk', 'Küstenfaden', 'Mainufer', 'Morgenwiese', 'Neulandpfad', 'Nordsteg',
                  'Oberried', 'Pfadwechsel', 'Riedblick', 'Schilfgrund', 'Sonnenwinkel',
                  'Stadtfaden', 'Tannbach', 'Wellenwerk', 'Wertbogen', 'Zeilenfeld')
EMPLOYER_TYPES = ('Bildungswerk gGmbH', 'Digital GmbH', 'Forschungsinstitut', 'Verbund',
                  'Akademie', 'Stadtlabor', 'Stiftung', 'Technologiegenossenschaft')
LOCATIONS = ('Frankfurt am Main', 'Frankfurt am Main', 'Darmstadt', 'Offenbach am Main',
             'Wiesbaden', 'Mainz', 'Köln', 'Berlin', 'Hamburg', 'Leipzig', 'Stuttgart', 'München',
             'Bundesweit', 'Frankfurt am Main / Remote', '')
WORK_MODELS = ('Hybrid', 'Hybrid', 'Vor Ort', 'Remote innerhalb Deutschlands',
               'Remote europaweit', 'Mobiles Arbeiten nach Absprache', '', '')
HOURS = ('40 Std./Woche', '39 Std./Woche', '35 Std./Woche', '20–30 Std./Woche',
         'Teilzeit möglich', '50–75 %', '16–20 Std./Woche', 'Vollzeit', '', '')
EMPLOYMENT = ('Unbefristet', 'Unbefristet', 'Befristet auf zwei Jahre',
              'Projektvertrag', 'Werkstudium', '')
STATUSES = ('Gesammelt', 'Gesammelt', 'Gesammelt', 'Vertieft prüfen', 'Bewerbung vorbereiten',
            'Beworben', 'Rückmeldung ausstehend', 'Interview vereinbart', 'Abgesagt', 'Später prüfen', '')
PRIORITIES = ('A', 'B', 'B', 'C', '', '', '', 'Nach Gespräch')
REQUIREMENTS = (
    'Erfahrung in der Koordination interdisziplinärer Teams und klare Kommunikation.',
    'Kenntnisse in qualitativen Interviews, Auswertung und adressatengerechter Dokumentation.',
    'Sicherer Umgang mit Workshop-Moderation und digitalen Lernformaten.',
    'Kenntnisse im öffentlichen Sektor sind erwünscht. Entscheidungsspielraum klären.',
    'Mehrjährige Erfahrung in Projektarbeit. Kenntnisse in digitaler Barrierefreiheit sind von Vorteil.',
    '',
)
NEXT_STEPS = ('Arbeitszeit und Präsenzregelung klären', 'Portfolio auf zwei Referenzen kürzen',
              'Ansprechperson für Rückfrage heraussuchen', 'Mögliche Aufgaben im Team abgleichen', '', '')


def make_rows():
    rng = random.Random(738)
    today = cockpit.calendar_today()

    def day(offset):
        return (today + timedelta(days=offset)).isoformat()

    seen_roles = set()
    rows = []
    for number in range(1, 489):
        if number <= len(FIRST_JOBS):
            employer, title, location, model, hours, priority, status = FIRST_JOBS[number - 1]
        else:
            while True:
                employer = f'{rng.choice(EMPLOYER_NAMES)} {rng.choice(EMPLOYER_TYPES)}'
                title = rng.choice(ROLES) + rng.choice(SPECIALTIES)
                if (employer, title) not in seen_roles:
                    break
            location, model, hours, priority, status = (
                rng.choice(options) for options in (LOCATIONS, WORK_MODELS, HOURS, PRIORITIES, STATUSES)
            )
        seen_roles.add((employer, title))
        posted = -rng.randint(2, 260)
        checked = number % 4 != 0 and number != 6
        row = dict(
            id=f'SYN-{number:03}', employer=employer, title=title,
            location=location, work_model=model, hours=hours, employment=rng.choice(EMPLOYMENT),
            priority=priority, application_status=status, added_on=day(posted),
            checked_on=day(rng.randint(posted, -1)) if checked else '',
            url=f'https://stellen.example/anzeige/{number:03}' if number % 9 else '',
            requirements=rng.choice(REQUIREMENTS), next_step=rng.choice(NEXT_STEPS),
            availability='In der Anzeige als offen geführt; aktueller Stand ungeklärt.' if checked else '',
            salary=rng.choice(('52.000–64.000 € brutto/Jahr', 'TVöD E 11', 'Nach Vereinbarung'))
            if number % 5 == 2 else '',
            applied_on=day(rng.randint(posted, -1)) if status in (
                'Beworben', 'Rückmeldung ausstehend', 'Interview vereinbart', 'Abgesagt'
            ) else '',
            followup_on=day(rng.randint(-8, 30)) if status and number % 11 == 2 else '',
            evidence='Fiktive Anzeige für die Oberflächenprüfung. Keine tatsächliche Arbeitgeberquelle.'
            if checked else '',
        )
        if number == 2:
            row['notes'] = 'Suchprobe: Transferwerkstatt. Beim Erstgespräch nach Budget und Lernplattform fragen.'
        if number == 5:
            row['requirements'] = ('Konzeption, Begleitung und Auswertung von Lernformaten.\n'
                                   'Die Anforderungen an Hochschulabschlüsse, Methodenkompetenz und '
                                   'Zusammenarbeit mit den Praxispartnern im Verbund sind ausführlich beschrieben.\n' * 4)
        if number % 19 == 6:
            row['notes'] = 'Anzeigenangaben bleiben offen. Fragen für das Erstgespräch sammeln.'
        rows.append(row)
    return rows


def add_workspace_examples(db):
    snippets = [
        ('Frage zum Arbeitsmodell', 'Wie organisiert das Team die Zusammenarbeit zwischen Büro und Homeoffice?'),
        ('Projektbeispiel', 'Bei einem gemeinsamen Projekt habe ich die Fragestellung geklärt, Beteiligte zusammengebracht und die Ergebnisse dokumentiert.'),
        ('Dank nach dem Gespräch', 'Vielen Dank für das Gespräch und den Einblick in die Aufgaben des Teams.'),
    ]
    for title, body in snippets:
        cockpit.save_snippet(db, {'id': None, 'version': 0, 'title': title, 'body': body})
    source = 'https://stellen.example/werkstatt/koordination'
    cockpit.stage(db, {'schema_version': 1, 'proposals': [{
        'id': 'DEMO-WERKSTATT', 'base_version': 0,
        'research': {'employer': 'Werkstatt am Fluss', 'title': 'Koordination Bildungsprojekte',
                     'url': source, 'location': 'Mainz', 'evidence': 'Fiktiver archivierter Ausschreibungstext.'},
        'sources': [{'url': source, 'checked_at': '2020-05-20',
                     'note': 'Synthetischer historischer Beleg. Verfügbarkeit offen.'}],
        'rationale': 'Beispiel für eine einzeln zu prüfende neue Stelle.',
    }]})


def seed(target, *, workspace_examples=False):
    rows = make_rows()
    content = io.StringIO(newline='')
    writer = csv.DictWriter(content, fieldnames=cockpit.FIELDS)
    writer.writeheader()
    writer.writerows(rows)

    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)
    db = None
    try:
        db = cockpit.connect(target)
        result = cockpit.import_csv(db, content.getvalue().encode(), 'synthetische-sammlung.csv')
        for number in (1, 8, 11, 74, 196, 343, 488):
            row = rows[number - 1]
            cockpit.save_personal(db, row['id'], {key: row.get(key, '') for key in cockpit.PERSONAL}, 1, favorite=True)
        for number, due_in in ((1, 3), (5, 9), (11, 1), (74, -3), (130, 15), (308, 20)):
            job = rows[number - 1]
            today = cockpit.calendar_today()
            cockpit.correct_research(db, job['id'], 1, {
                'deadline_on': (today + timedelta(days=due_in)).isoformat(),
                'deadline_source_url': f'https://stellen.example/anzeige/{number:03}#frist',
                'deadline_checked_on': today.isoformat(),
                'deadline_note': 'Fiktive Frist für die Oberflächenprüfung.',
            }, 'Synthetischer Belegeintrag')
        if workspace_examples:
            add_workspace_examples(db)
    except BaseException:
        if db is not None:
            db.close()
            db = None
        target.unlink()
        raise
    finally:
        if db is not None:
            db.close()
    return result['added']


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('target', type=Path, help='A new database path; existing paths are refused')
    parser.add_argument('--workspace-examples', action='store_true',
                        help='Include fictional reusable texts and a pending historical proposal')
    args = parser.parse_args()
    try:
        count = seed(args.target, workspace_examples=args.workspace_examples)
    except FileExistsError:
        parser.error('The target already exists. Choose a new path.')
    print(f'{count} fictional jobs seeded in {args.target.resolve()}')
