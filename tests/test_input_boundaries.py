"""Synthetic input, recovery and startup checks without a listening socket."""
import base64
import io
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from zoneinfo import ZoneInfoNotFoundError

import cockpit as c
from test_cockpit import approved_csv_import, csv_bytes, proposal, request_headers, row


class InputBoundaryTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.path = self.root / 'working.sqlite3'
        self.db = c.connect(self.path)
        self.addCleanup(self.db.close)
        c.init(self.db)
        c.import_csv(self.db, csv_bytes([row()]))

    def post(self, route, raw, expected_status):
        handler = c.Handler.__new__(c.Handler)
        host = '127.0.0.1:19877'
        handler.server = SimpleNamespace(db=self.db, expected_host=host, token='synthetic')
        handler.headers = request_headers(handler.server, raw)
        handler.path, handler.rfile, handler.send = route, io.BytesIO(raw), Mock()
        handler.do_POST()
        status, response = handler.send.call_args.args
        self.assertEqual(status, expected_status, response)
        return response

    def test_ambiguous_or_incomplete_writes_stop_before_opening_a_transaction(self):
        raw = c.dump(proposal()).encode()
        for key, value, status in (
                ('Content-Length', str(len(raw)), 400), ('Content-Type', 'application/json', 415),
                ('Transfer-Encoding', 'chunked', 400), ('Origin', 'http://127.0.0.1:19877', 403),
                ('X-Cockpit-Token', 'synthetic', 403), ('Sec-Fetch-Site', 'same-site', 403),
                (None, None, 400)):
            with self.subTest(key=key):
                handler = c.Handler.__new__(c.Handler)
                handler.server = SimpleNamespace(db=Mock(), expected_host='127.0.0.1:19877', token='synthetic')
                handler.headers = request_headers(handler.server, raw)
                if key:
                    handler.headers[key] = value
                else:
                    handler.headers.replace_header('Content-Length', str(len(raw) + 1))
                handler.path, handler.rfile, handler.send = '/api/proposals', io.BytesIO(raw), Mock()
                handler.do_POST()
                self.assertEqual(handler.send.call_args.args[0], status)
                self.assertEqual(handler.server.db.mock_calls, [])

    def test_changed_file_stops_reads_downloads_and_edits_before_touching_sqlite(self):
        original = c.describe_workspace(self.db)
        before = self.path.read_bytes()
        self.db.close()
        self.path.rename(self.root/'first.sqlite3')
        handler = c.Handler.__new__(c.Handler)
        handler.server = SimpleNamespace(active_database=original, db=Mock(),
                                         expected_host='127.0.0.1:19877', token='synthetic')
        handler.send = Mock()
        for replacement in (False, True):
            if replacement:
                self.path.write_bytes(before)
                self.assertNotEqual(c.workspace_file_key(self.path), original['file_key'])
            for path in ('/api/state', '/api/calendar', '/api/backup', '/api/export.csv', '/api/personal'):
                with self.subTest(path=path, replacement=replacement):
                    raw = b'{}'
                    handler.send.reset_mock()
                    handler.headers = request_headers(handler.server, raw)
                    handler.path, handler.rfile = path, io.BytesIO(raw)
                    if path == '/api/personal':
                        handler.do_POST()
                    else:
                        handler.do_GET()
                    status, payload = handler.send.call_args.args
                    self.assertEqual(status, 409)
                    self.assertIs(payload['file_changed'], True)
                    self.assertEqual(handler.server.db.mock_calls, [])
        self.assertEqual(self.path.read_bytes(), before)

    def test_safe_start_modes_never_replace_a_missing_or_existing_workspace(self):
        before = self.path.read_bytes()
        with self.assertRaises(FileExistsError):
            c.connect(self.path, mode='new')
        self.assertEqual(self.path.read_bytes(), before)
        target = self.root / 'work ?#%' / 'new file.sqlite3'
        with self.assertRaises(sqlite3.OperationalError):
            c.connect(target, mode='existing')
        self.assertFalse(target.parent.exists())
        db = c.connect(target, mode='new')
        db.close()
        target.chmod(0o644)
        permissions = target.stat().st_mode
        with self.assertRaisesRegex(ValueError, 'Leere Datei'):
            c.connect(target, mode='existing')
        self.assertEqual(target.stat().st_mode, permissions)
        self.assertEqual(target.stat().st_size, 0)
        db = c.connect(target)
        c.init(db)
        db.close()
        db = c.connect(target, mode='existing')
        self.assertEqual(c.working_schema(db), 2)
        db.close()

    def duplicate_proposal(self):
        return c.dump(proposal(hours='30h')).replace('"hours":"30h"', '"hours":"private sentinel","hours":"30h"')

    def test_redirected_cli_output_is_utf8_even_with_legacy_shell_encoding(self):
        def run(*args, expected=0):
            result = subprocess.run(
                [sys.executable, '-B', str(c.ROOT/'cockpit.py'), '--db', self.path, *args],
                capture_output=True, timeout=10, env={**os.environ, 'PYTHONIOENCODING':'cp1252'})
            self.assertEqual(result.returncode, expected, result.stderr)
            self.assertNotIn(b'Traceback', result.stderr)
            return result.stdout.decode('utf-8')

        title = 'München / 東京'
        c.correct_research(self.db, 'SYN001', 1, {'title':title}, 'Source wording')
        self.assertEqual(json.loads(run('export-json'))['jobs'][0]['research']['title'], title)
        change = self.root/'変更.csv'
        change.write_bytes(csv_bytes([row(title='新しい題名')]))
        report = json.loads(run('import-csv',change,expected=2))
        self.assertEqual(report['conflicts'][0]['changes']['title']['current'],title)
        snapshot, backup = self.root/'東京.json', self.root/'東京.sqlite3'
        self.assertIn(str(snapshot), run('export-research',snapshot,'--id','SYN001'))
        self.assertEqual(json.loads(snapshot.read_bytes())['jobs'][0]['research']['title'],title)
        self.assertIn(str(backup), run('backup',backup))
        c.validate_backup(backup).close()

    def test_cli_rejects_duplicate_fields_before_creation_or_migration(self):
        with self.db:
            self.db.execute('DROP TABLE snippets')
            self.db.execute('PRAGMA user_version=1')
        old = self.path.read_bytes()
        missing = self.root / 'missing' / 'new.sqlite3'
        incoming = self.root / 'input.json'
        incoming.write_text(self.duplicate_proposal(), encoding='utf-8')
        for action, path in [('check-proposal', self.path), ('stage', self.path), ('stage', missing)]:
            with self.subTest(action=action, path=path.name):
                result = subprocess.run(
                    [sys.executable, '-B', str(c.ROOT / 'cockpit.py'), '--db', str(path), action, str(incoming)],
                    capture_output=True, timeout=10,
                )
                self.assertEqual(result.returncode, 1)
                self.assertIn(b'doppelte Feldnamen', result.stderr)
                self.assertNotIn(b'private sentinel', result.stderr)
                self.assertEqual(result.stdout, b'')
                self.assertFalse(missing.parent.exists())
                self.assertFalse((self.root / 'backups').exists())
                self.assertEqual(self.path.read_bytes(), old)

    def test_http_and_preview_refuse_ambiguous_or_unreadable_json_without_echo(self):
        before = self.db.serialize()
        for text, reason in [
            (self.duplicate_proposal(), 'doppelte Feldnamen'),
            (r'{"private sentinel":"\udc64"}', 'Unicode'),
            (r'{"\ud800":"private sentinel"}', 'Unicode'),
            ('{"private sentinel":' + '[' * 2000 + ']' * 2000 + '}', 'verschachtelt'),
            ('{"private sentinel":}', 'Ungültiges JSON'),
            ('{"private sentinel":9007199254740992}', 'Ganzzahl'),
            *(('{"private sentinel":' + number + '}', 'Zahl') for number in ['NaN', 'Infinity', '-Infinity', '1e500']),
        ]:
            for route, raw in [('/api/proposals', text.encode()),
                               ('/api/intake/preview', c.dump({'format': 'json', 'text': text}).encode())]:
                with self.subTest(route=route, reason=reason):
                    result = self.post(route, raw, 400)
                    self.assertIn(reason, result['error'])
                    self.assertNotIn('private sentinel', result['error'])
        self.assertIn('Unicode', self.post('/api/proposals', b'{"id":"\xff"}', 400)['error'])
        self.assertEqual(self.db.serialize(), before)

    def test_json_round_trip_keeps_paired_escapes_and_exact_integers(self):
        raw = b'\xef\xbb\xbf{"letter":"\\ud83d\\udcc4","version":9007199254740991}'
        self.assertEqual(c.strict_json(raw), {'letter': '📄', 'version': 2**53 - 1})

    def test_restore_rejects_ambiguous_or_unreadable_data_without_publishing(self):
        c.stage(self.db, proposal())
        c.save_snippet(self.db, {'id': None, 'version': 0, 'title': 'Demo', 'body': 'Demo'})
        original = self.db.serialize()
        raw = self.db.execute('SELECT payload FROM personal').fetchone()[0]
        research = c.jobs(self.db)[0]['research']
        source = self.root / 'source.sqlite3'
        target = self.root / 'copy.sqlite3'
        for sql, value in [
            ('UPDATE personal SET payload=?', raw[:-1] + ',"notes":"private sentinel"}'),
            ('UPDATE personal SET payload=?', raw[:-1] + r',"cover_letter_draft":"private sentinel\ud800"}'),
            ('UPDATE jobs SET research=?', c.dump(dict(research, deadline_on='2026-01-01'))),
            ('UPDATE jobs SET version=?', 2**53),
            ('UPDATE personal SET version=?', 2**53),
            ('UPDATE snippets SET version=?', 2**53),
            ('UPDATE proposals SET id=?', 2**53),
            ('UPDATE proposals SET base_version=?', 2**53),
            ('UPDATE imports SET id=?', 2**53),
            ('UPDATE audit SET id=? WHERE id=1', 2**53),
        ]:
            with self.subTest(sql=sql):
                source.write_bytes(original)
                fixture = sqlite3.connect(source)
                try:
                    with fixture:
                        fixture.execute(sql, (value,))
                finally:
                    fixture.close()
                before = source.read_bytes()
                upload = {'sqlite_base64': base64.b64encode(before).decode('ascii')}
                for restore, args in [(c.restore, (source, target)), (c.restore_uploaded_copy, (self.db, upload))]:
                    with self.assertRaisesRegex(ValueError, 'Nutzdaten') as error:
                        restore(*args)
                    self.assertNotIn('private sentinel', str(error.exception))
                    self.assertFalse(target.exists())
                    self.assertFalse(list(self.root.glob('restored-*')))
                    self.assertFalse(list(self.root.glob('.restore-check-*')))
                    self.assertEqual(source.read_bytes(), before)
                    self.assertEqual(self.db.serialize(), original)

    def test_limit_is_readable_but_version_overflow_never_commits(self):
        snippet = c.save_snippet(self.db, {'id': None, 'version': 0, 'title': 'Demo', 'body': 'Demo'})
        limit = 2**53 - 1
        with self.db:
            for table in ('jobs', 'personal', 'snippets'):
                self.db.execute('UPDATE ' + table + ' SET version=?', (limit,))
        pid, = c.stage(self.db, proposal(version=limit))['proposal_ids']
        self.assertEqual(c.inspect_database(self.path)['counts']['jobs'], 1)
        before = self.db.serialize()
        for action, args in [
            (c.save_selection, ({'id': 'SYN001', 'decision': 'saved', 'version': limit},)),
            (c.save_snippet, (dict(snippet, body='Changed', version=limit),)),
            (c.correct_research, ('SYN001', limit, {'title': 'New title'}, 'Change')),
            (c.resolve, (pid, True)),
            (approved_csv_import, (csv_bytes([row('SYN002'), row(title='New title')]),)),
        ]:
            with self.subTest(action=action.__name__):
                with self.assertRaisesRegex(ValueError, 'Ganzzahl'):
                    action(self.db, *args)
                self.assertEqual(self.db.serialize(), before)
        self.assertEqual(c.resolve(self.db, pid, False), {'state': 'rejected'})

    def test_generated_id_overflow_rolls_back_the_whole_transaction(self):
        pid, = c.stage(self.db, proposal())['proposal_ids']
        c.resolve(self.db, pid, False)
        for table, action, body in [
            ('proposals', c.stage, proposal()),
            ('imports', c.import_csv, csv_bytes([row('SYN002')])),
            ('audit', c.save_selection, {'id': 'SYN001', 'decision': 'saved', 'version': 1}),
        ]:
            with self.subTest(table=table):
                with self.db:
                    self.db.execute(f'UPDATE {table} SET id=? WHERE id=1', (2**53 - 1,))
                before = self.db.serialize()
                with self.assertRaisesRegex(ValueError, 'Ganzzahl'):
                    action(self.db, body)
                self.assertEqual(self.db.serialize(), before)

    def test_listing_links_share_the_same_boundary_on_input(self):
        for bad in ['https://bad host.example.org/job', 'https://example.org:90000/job']:
            with self.subTest(url=bad):
                initial = self.db.serialize()
                with self.assertRaises(ValueError):
                    c.stage(self.db, proposal(url=bad))
                with self.assertRaises(ValueError):
                    c.parse_csv(csv_bytes([row(url=bad)]))
                fields = {k: row('SYN002', url=bad)[k] for k in c.MANUAL_FIELDS}
                self.post('/api/manual', c.dump({'fields': fields}).encode(), 400)
                self.post('/api/correct-research', c.dump({'id': 'SYN001', 'version': 1,
                          'patch': {'url': bad}, 'reason': 'Check link'}).encode(), 400)
                self.assertEqual(self.db.serialize(), initial)

    def test_legacy_deadline_and_link_allow_backup_inspection_and_correction(self):
        deadline = dict(deadline_on='0026-04-04', deadline_checked_on='2026-03-29',
                        deadline_source_url='https://example.org/job', deadline_note='As entered')
        bad = 'https://example.org:90000/job'
        source = [{'url': deadline['deadline_source_url'], 'checked_at': '2026-03-29', 'note': 'Old check'}]
        original = {**c.jobs(self.db)[0]['research'], **deadline, 'url': bad}
        with self.db:
            self.db.execute('UPDATE jobs SET research=?', (c.dump(original),))
            self.db.execute("INSERT INTO proposals(job_id,base_version,patch,sources,rationale,state,created_at,resolved_at) "
                            "VALUES ('SYN001',1,?,?,?,'rejected',?,?)",
                            (c.dump(deadline), c.dump(source), 'Historical input', c.now(), c.now()))
        path = self.root / 'legacy.sqlite3'
        c.backup(self.db, path)
        saved = c.validate_backup(path)
        try:
            saved.row_factory = sqlite3.Row
            self.assertEqual(c.jobs(saved)[0]['research'], original)
            self.assertEqual(c.proposals(saved)[0]['state'], 'rejected')
        finally:
            saved.close()
        c.correct_research(self.db, 'SYN001', 1, {'hours': '30'}, 'Unrelated correction')
        self.assertEqual(c.jobs(self.db)[0]['research']['url'], bad)
        c.correct_research(self.db, 'SYN001', 2, {'url': 'https://example.org/job',
                           **deadline, 'deadline_on': '2026-04-04'}, 'Year and link confirmed')
        self.assertEqual(c.jobs(self.db)[0]['research']['deadline_on'], '2026-04-04')

    def test_manual_evidence_rejects_unusable_urls_and_allows_clearing(self):
        body = {'id': 'SYN001', 'version': 1, 'patch': {}, 'reason': 'Test'}
        deadline = dict(deadline_on='2026-01-02', deadline_checked_on='2020-01-01',
                        deadline_source_url='https://example.org:443/job', deadline_note='Test')
        before = self.db.serialize()
        for url in ['https://example.org:abc/job', 'https://example org/job', 'https://example.org:65536/job']:
            for change in [dict(patch=dict(deadline, deadline_source_url=url)),
                           dict(review={'url': url, 'checked_on': '2020-01-01'})]:
                with self.subTest(url=url, field=next(iter(change))):
                    self.post('/api/correct-research', c.dump({**body, **change}).encode(), 400)
                    self.assertEqual(self.db.serialize(), before)
        saved = self.post('/api/correct-research', c.dump(dict(body, patch=deadline)).encode(), 200)
        self.assertEqual(saved['version'], 2)
        self.assertEqual(c.jobs(self.db)[0]['research']['deadline_source_url'], deadline['deadline_source_url'])
        clear = dict(body, version=2, patch=dict.fromkeys(c.DEADLINE, ''))
        self.post('/api/correct-research', c.dump(clear).encode(), 200)
        self.assertTrue(all(c.jobs(self.db)[0]['research'][key] == '' for key in c.DEADLINE))

    @patch.dict(os.environ, {'JOBCOCKPIT_TIMEZONE': 'Europe/Berlin'})
    def test_unavailable_timezone_prevents_creation_or_migration_but_allows_inspection(self):
        with self.db:
            self.db.execute('DROP TABLE snippets')
            self.db.execute('PRAGMA user_version=1')
        before = self.path.read_bytes()
        missing = self.root / 'missing' / 'new.sqlite3'
        with patch.object(c, 'HTTPServer'), patch.object(c, 'ZoneInfo', side_effect=ZoneInfoNotFoundError()):
            for path in (self.path, missing):
                with self.assertRaisesRegex(ValueError, 'Zeitzonendaten'):
                    c.serve_local(path, 8765)
            self.assertEqual(c.inspect_database(self.path)['schema_version'], 1)
        self.assertEqual(self.path.read_bytes(), before)
        self.assertFalse(missing.parent.exists())
        self.assertFalse((self.root / 'backups').exists())

    @unittest.skipUnless(os.name == 'posix', 'POSIX file modes')
    def test_foreign_file_permissions_remain_unchanged(self):
        foreign = self.root / 'other.sqlite3'
        db = sqlite3.connect(foreign)
        try:
            db.execute('CREATE TABLE other_app(id INTEGER)')
        finally:
            db.close()
        foreign.chmod(0o644)
        before = foreign.read_bytes()
        with patch.object(c, 'HTTPServer') as server:
            with self.assertRaisesRegex(ValueError, 'Schema'):
                c.serve_local(foreign, 8765)
            server.return_value.server_close.assert_called_once()
        self.assertEqual(foreign.read_bytes(), before)
        self.assertEqual(foreign.stat().st_mode & 0o777, 0o644)
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
