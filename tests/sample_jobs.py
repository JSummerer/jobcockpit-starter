"""A fictional job search left on Friday and reopened on Monday 14 December."""
import csv
import io
from unittest.mock import patch

import cockpit


RAIL = 'https://willowcut.example/jobs/service-designer'
LIBRARY = 'https://moorbridge.example/jobs/user-researcher'

JOBS = (
    dict(id='RAIL-18', employer='Willow Cut Rail', title='Service Designer',
         url=RAIL, added_on='2026-12-09', location='Leeds', work_model='Hybrid',
         hours='Full time, 35 hours', employment='Permanent contract', salary='£42,000–£48,000',
         requirements='Run field studies at stations. Show how you tested a change with passengers and staff.',
         evidence='The team designs support for passengers when trains are cancelled.'),
    dict(id='LIB-27', employer='Moorbridge Libraries', title='User Researcher',
         url=LIBRARY, added_on='2026-12-10', location='Leeds', work_model='Hybrid after training',
         hours='Part time, 28 hours over four days', employment='Fixed term, 18 months',
         requirements='Plan inclusive interviews with people who use the home library service.',
         notes='Four days would fit. I could commute every day for a few weeks.',
         next_step='Check how long I’d need to be in the office every day', followup_on='2026-12-15'),
    dict(id='HOME-42', employer='Harbour Loom Housing', title='Content Designer',
         url='https://harbourloom.example/jobs/content-designer', added_on='2026-11-25',
         location='York', work_model='Fully remote within the UK', hours='Full time, 37 hours',
         requirements='Write and test plain English instructions for tenants reporting repairs.',
         application_status='Awaiting reply', applied_on='2026-12-01',
         notes='They expected to shortlist on Friday. I sent the repairs guide as my writing sample.',
         next_step='Ask whether the interview dates are set', followup_on='2026-12-14'),
    dict(id='WEIR-35', employer='North Weir Studio', title='Experience Designer',
         url='https://northweir.example/jobs/experience-designer', added_on='2026-12-08',
         location='Sheffield', work_model='On-site', hours='Full time, 40 hours',
         requirements='Install and test exhibition displays at client sites most weekends.',
         notes='I can travel for an opening, but I want to keep most weekends free.'),
)

DRAFT = (
    'Dear Willow Cut team,\n\n'
    'When I missed the last connection home, the station screen told me exactly how late my train was. '
    'It was the person at the ticket desk who drew me a route home on the night bus.\n\n'
    'I’d like to help your team make that kind of advice easier to find during disruptions.'
)


def prepare(db):
    # Give the sample real save history. Restore the fixture clock before the visitor starts editing.
    with patch.object(cockpit, 'now', return_value='2026-12-11T14:15:00+00:00'):
        content = io.StringIO(newline='')
        writer = csv.DictWriter(content, fieldnames=cockpit.FIELDS)
        writer.writeheader()
        writer.writerows(JOBS)
        cockpit.import_csv(db, content.getvalue().encode(), 'fictional-jobs.csv')
        cockpit.save_selection(db, {'id': 'WEIR-35', 'version': 1, 'decision': 'pass'})

        deadline = RAIL + '#apply'
        note = 'Submit a cover letter and one case study by noon UK time.'
        friday = cockpit.stage(db, {'schema_version': 1, 'proposals': [{
            'id': 'RAIL-18', 'base_version': 1,
            'research': {'work_model': 'Hybrid with three office days a week', 'checked_on': '2026-12-10',
                         'deadline_on': '2026-12-17', 'deadline_source_url': deadline,
                         'deadline_checked_on': '2026-12-10', 'deadline_note': note},
            'sources': [{'url': RAIL, 'checked_at': '2026-12-10',
                         'note': 'The design team works in Leeds on Tuesdays, Wednesdays and Thursdays.'},
                        {'url': deadline, 'checked_at': '2026-12-10', 'note': note}],
            'rationale': 'The full job description gives the team’s office days and closing date.',
        }]})
        cockpit.resolve(db, friday['proposal_ids'][0], True)
        cockpit.save_snippet(db, {
            'id': None, 'version': 0, 'title': 'Testing a diversion map',
            'body': 'At the bus station, I watched people walk past the help desk to ask drivers about diversions. '
                    'I sketched a map with two drivers and tested it with passengers at the stop. '
                    'We replaced street names with landmarks people recognised.',
        })
        personal = dict.fromkeys(cockpit.PERSONAL, '')
        personal.update(priority='A', application_status='Drafting',
                        notes='Add the diversion map example. Explain why we switched to landmarks.')
        cockpit.save_personal(db, 'RAIL-18', personal, 1, DRAFT, favorite=True)

    cockpit.stage(db, {'schema_version': 1, 'proposals': [{
        'id': 'LIB-27', 'base_version': 1,
        'research': {'work_model': 'Hybrid after six weeks in the office, then one office day a week'},
        'sources': [{'url': LIBRARY + '#training', 'checked_at': '2026-12-11',
                     'note': 'All training takes place in Leeds for the first six weeks. '
                             'After that, the team meets in the office every Wednesday.'}],
        'rationale': 'The training section explains when hybrid work starts and how often the team meets.',
    }]})
