"""Calendar and proposal history across zones, with synthetic SQLite files only."""
import base64
import io
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from zoneinfo import ZoneInfoNotFoundError

import cockpit as c
from test_cockpit import csv_bytes, proposal, request_headers, row


def calendar(zone):
    return patch.dict(os.environ, {'JOBCOCKPIT_TIMEZONE': zone})


class CalendarTests(unittest.TestCase):
    instant = '2026-03-29T22:30:00+00:00'

    def setUp(self):
        self.enterContext(patch.object(c, 'now', return_value=self.instant))
        self.enterContext(patch.dict(os.environ))
        os.environ.pop('JOBCOCKPIT_TIMEZONE', None)
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = self.root / 'working.sqlite3'
        self.db = c.connect(self.path)
        self.addCleanup(self.db.close)
        c.init(self.db)
        c.import_csv(self.db, csv_bytes([row(followup_on='2026-03-30', applied_on='2026-03-28')]))

    def request(self, route, body=None, *, container=False):
        handler = c.Handler.__new__(c.Handler)
        host = '127.0.0.1:19877'
        handler.server = SimpleNamespace(
            db=self.db, expected_host=host, token='synthetic', application_build=None,
            server_address=('127.0.0.1', 19877), container_listener=container,
        )
        handler.path, handler.headers, handler.send = route, request_headers(handler.server), Mock()
        if body is None:
            handler.do_GET()
        else:
            raw = c.dump(body).encode()
            handler.headers = request_headers(handler.server, raw)
            handler.rfile = io.BytesIO(raw)
            handler.do_POST()
        status, response = handler.send.call_args.args
        self.assertEqual(status, 200, response)
        return response

    def test_calendar_read_and_reload_change_the_day_but_never_shift_saved_dates(self):
        before = self.db.serialize()
        for zone, day in [(None, '2026-03-30'), ('America/Los_Angeles', '2026-03-29'),
                          ('Asia/Kathmandu', '2026-03-30'), ('UTC', '2026-03-29')]:
            with self.subTest(zone=zone):
                if zone:
                    os.environ['JOBCOCKPIT_TIMEZONE'] = zone
                expected = {'calendar_timezone': zone or 'Europe/Berlin', 'calendar_today': day}
                self.assertEqual(self.request('/api/calendar'), expected)
                state = self.request('/api/state')
                self.assertEqual({key: state[key] for key in expected}, expected)
                personal = state['jobs'][0]['personal']
                self.assertEqual(personal['followup_on'], '2026-03-30')
                self.assertEqual(personal['applied_on'], '2026-03-28')
                self.assertEqual(before, self.db.serialize())

    def test_daylight_transitions_and_fractional_offsets(self):
        for zone, instant, local in [
            ('Europe/Berlin', '2026-03-29T00:59:59+00:00', '2026-03-29T01:59:59+01:00'),
            ('Europe/Berlin', '2026-03-29T01:00:00+00:00', '2026-03-29T03:00:00+02:00'),
            ('Europe/Berlin', '2026-10-25T00:30:00+00:00', '2026-10-25T02:30:00+02:00'),
            ('Europe/Berlin', '2026-10-25T01:30:00+00:00', '2026-10-25T02:30:00+01:00'),
            ('Asia/Kathmandu', '2026-03-29T18:14:59+00:00', '2026-03-29T23:59:59+05:45'),
            ('Asia/Kathmandu', '2026-03-29T18:15:00+00:00', '2026-03-30T00:00:00+05:45'),
        ]:
            with self.subTest(zone=zone, instant=instant), calendar(zone):
                c.now.return_value = instant
                self.assertEqual(c.calendar_now().isoformat(), local)

    def test_manual_capture_and_review_use_selected_day(self):
        fields = dict.fromkeys(c.MANUAL_FIELDS, '')
        fields.update(employer='Fictional', title='Analyst', url='https://example.org/role')
        with calendar('America/Los_Angeles'):
            rid = c.create_manual(self.db, fields)['id']
            job = next(item for item in c.jobs(self.db) if item['id'] == rid)
            self.assertEqual(job['research']['added_on'], '2026-03-29')
            review = {'url': fields['url'], 'checked_on': '2026-03-30'}
            before = self.db.serialize()
            with self.assertRaisesRegex(ValueError, 'Zukunft'):
                c.correct_research(self.db, rid, 1, {}, 'Test', review=review)
            self.assertEqual(self.db.serialize(), before)
        c.correct_research(self.db, rid, 1, {}, 'Test', review=review)
        job = next(item for item in c.jobs(self.db) if item['id'] == rid)
        self.assertEqual(job['research']['checked_on'], '2026-03-30')
        self.assertEqual(job['research']['added_on'], '2026-03-29')

    def test_proposal_keeps_its_staging_day_through_backup_restore_and_acceptance(self):
        doc = proposal(deadline_on='2026-04-04', deadline_checked_on='2026-03-30',
                       deadline_source_url='https://example.org/job', deadline_note='Test')
        doc['proposals'][0]['sources'][0]['checked_at'] = '2026-03-30'
        with calendar('America/Los_Angeles'):
            with self.assertRaisesRegex(ValueError, 'America/Los_Angeles'):
                c.stage(self.db, doc)
        with calendar('Asia/Kathmandu'):
            pid, = c.stage(self.db, doc)['proposal_ids']
        self.assertEqual(c.proposals(self.db)[0]['created_at'], '2026-03-30T04:15:00+05:45')
        self.assertEqual(self.db.execute('SELECT occurred_at FROM audit ORDER BY id DESC').fetchone()[0],
                         self.instant)
        saved, copy = self.root / 'saved.sqlite3', self.root / 'copy.sqlite3'
        c.backup(self.db, saved)
        with calendar('America/Los_Angeles'):
            c.restore(saved, copy)
            restored = c.connect(copy)
            self.addCleanup(restored.close)
            self.assertIsNone(c.proposals(restored)[0]['review_block_reason'])
            c.resolve(restored, pid, True)
            record, = c.jobs(restored)
            self.assertEqual(record['research']['deadline_on'], '2026-04-04')
            self.assertEqual(record['research']['deadline_checked_on'], '2026-03-30')
            self.assertEqual(record['personal']['followup_on'], '2026-03-30')
            self.assertEqual(c.proposals(self.db)[0]['state'], 'pending')

    def test_preparing_a_duplicate_update_requires_the_actual_source_day_in_the_current_zone(self):
        doc = proposal('AGENT-NEW', 0, employer='Synthetic Example', title='Synthetic Coordinator',
                       url='https://example.org/job', evidence='Confirmed hours', hours='37')
        doc['proposals'][0]['sources'][0]['checked_at'] = '2026-03-30'
        with calendar('Asia/Kathmandu'):
            pid, = c.stage(self.db, doc)['proposal_ids']
        body = {'id': pid, 'new_id': 'AGENT-NEW', 'target_id': 'SYN001', 'version': 1, 'fields': ['hours']}
        with calendar('America/Los_Angeles'):
            before = self.db.serialize()
            pending, = self.request('/api/state')['proposals']
            self.assertIsNone(pending['review_block_reason'])
            self.assertEqual(pending['update_available_on'], '2026-03-30')
            with self.assertRaisesRegex(ValueError, 'America/Los_Angeles'):
                c.propose_as_update(self.db, body)
            self.assertEqual(self.db.serialize(), before)
            c.now.return_value = '2026-03-30T07:01:00+00:00'
            self.assertNotIn('update_available_on', c.proposals(self.db)[0])
            self.assertEqual(c.propose_as_update(self.db, body)['state'], 'pending')
            self.assertEqual(c.proposals(self.db)[0]['sources'], pending['sources'])

    def test_zero_offset_distinguishes_new_calendar_from_legacy_berlin(self):
        for zone in ('UTC', 'Europe/London'):
            with self.subTest(zone=zone), calendar(zone):
                c.now.return_value = '2026-12-01T23:30:00+00:00'
                pid, = c.stage(self.db, proposal())['proposal_ids']
                timestamp = c.proposals(self.db)[0]['created_at']
                self.assertEqual(timestamp, '2026-12-01T23:30:00Z')
                self.assertEqual(c.proposal_staging_day(timestamp), c.date(2026, 12, 1))
                self.assertEqual(c.proposal_staging_day(c.now()), c.date(2026, 12, 2))
                c.resolve(self.db, pid, False)

    def test_utc_without_zone_data_preserves_legacy_pending_for_later_review(self):
        doc = proposal()
        doc['proposals'][0]['sources'][0]['checked_at'] = '2026-03-30'
        pid, = c.stage(self.db, doc)['proposal_ids']
        with self.db:
            self.db.execute('UPDATE proposals SET created_at=?', (self.instant,))
        with calendar('UTC'), patch.object(c, 'ZoneInfo', side_effect=ZoneInfoNotFoundError()):
            before = self.db.serialize()
            state = self.request('/api/state')
            self.assertEqual(state['calendar_today'], '2026-03-29')
            reason = state['proposals'][0]['review_block_reason']
            self.assertIn('Zeitzonendaten für Europe/Berlin', reason)
            self.assertNotIn('verwerfen', reason)
            with self.assertRaisesRegex(ValueError, 'Zeitzonendaten'):
                c.resolve(self.db, pid, True)
            self.assertEqual(before, self.db.serialize())
            new = proposal('NEW', 0, employer='Demo', title='Demo', url='https://example.org/new', evidence='Demo')
            new['proposals'][0]['sources'][0]['checked_at'] = '2026-03-29'
            fresh, = c.stage(self.db, new)['proposal_ids']
            c.resolve(self.db, fresh, True)
        with calendar('UTC'):
            c.resolve(self.db, pid, True)

    def test_invalid_calendar_does_not_open_or_migrate_a_working_database(self):
        with self.db:
            self.db.execute('DROP TABLE snippets')
            self.db.execute('PRAGMA user_version=1')
        before = self.path.read_bytes()
        missing = self.root / 'missing' / 'db.sqlite3'
        for zone in ['', 'localtime', '../UTC', '/etc/localtime', 'posix/Europe/Berlin', 'No/Such_Zone']:
            with self.subTest(zone=zone), calendar(zone), patch.object(c, 'HTTPServer') as server:
                for target in (self.path, missing):
                    with self.assertRaisesRegex(ValueError, 'JOBCOCKPIT_TIMEZONE'):
                        c.serve_local(target, 8765)
                server.assert_not_called()
                self.assertEqual(c.inspect_database(self.path)['schema_version'], 1)
        document = self.root / 'in.json'
        document.write_text(c.dump(proposal()), encoding='utf-8')
        with calendar('No/Such_Zone'):
            for target in (self.path, missing):
                result = subprocess.run(
                    [sys.executable, '-B', str(c.ROOT / 'cockpit.py'), '--db', str(target), 'stage', str(document)],
                    capture_output=True, timeout=10,
                )
                self.assertEqual(result.returncode, 1)
                self.assertIn(b'JOBCOCKPIT_TIMEZONE', result.stderr)
        self.assertEqual(before, self.path.read_bytes())
        self.assertFalse(missing.parent.exists())
        self.assertFalse((self.root / 'backups').exists())

    def test_restore_activation_includes_selected_calendar_for_both_deployments(self):
        body = {'sqlite_base64': base64.b64encode(self.db.serialize()).decode('ascii')}
        for container in (False, True):
            with self.subTest(container=container), calendar('America/Toronto'):
                result = self.request('/api/restore-copy', body, container=container)
                args = shlex.split(result['start_command'])
                self.assertEqual(args[0], 'env')
                self.assertIn('JOBCOCKPIT_TIMEZONE=America/Toronto', args)
                self.assertTrue(result['active_unchanged'])
                self.assertEqual(c.inspect_database(result['path'])['counts']['jobs'], 1)
                if container:
                    self.assertIn('JOBCOCKPIT_DB=' + result['filename'], args)
                    self.assertIn('JOBCOCKPIT_DB_MODE=existing', args)
                    self.assertIn('JOBCOCKPIT_PORT=19877', args)
                    self.assertEqual(args[-5:], ['docker', 'compose', 'up', '-d', 'app'])
                else:
                    self.assertEqual(args[-7:], ['--db', result['path'], 'serve', '--mode', 'existing', '--port', '19877'])

    def test_calendar_year_limits_reject_unrepresentable_days(self):
        for instant in ['0999-01-03T00:00:00+00:00', '9999-12-31T23:30:00+00:00']:
            with self.subTest(instant=instant):
                c.now.return_value = instant
                with self.assertRaises(ValueError):
                    c.calendar_today()
                with self.assertRaises(ValueError):
                    c.proposal_staging_day(instant)
        c.now.return_value = self.instant
        doc = proposal()
        doc['proposals'][0]['sources'][0]['checked_at'] = '0999-01-01'
        with self.assertRaisesRegex(ValueError, '1000'):
            c.stage(self.db, doc)
