"""Synthetic API checks with real SQLite transactions, without a listening socket."""
import base64
import io
import json
from pathlib import Path
import shlex
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import cockpit as c
from test_cockpit import csv_bytes, proposal, request_headers, row


class WorkflowRecoveryTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name, 'synthetic.sqlite3')
        self.db = c.connect(self.path)
        self.addCleanup(self.db.close)
        c.init(self.db)
        c.import_csv(self.db, csv_bytes([row()]))
        self.handler = c.Handler.__new__(c.Handler)
        self.handler.server = SimpleNamespace(
            db=self.db, token='synthetic-token', expected_host='127.0.0.1:19877',
            server_address=('127.0.0.1', 19877), container_listener=False, application_build=None,
        )
        self.handler.headers = request_headers(self.handler.server)
        self.handler.send = Mock()

    def test_concurrent_acceptance_never_splits_the_workspace_snapshot(self):
        # WAL permits a second connection to finish its write while this read is open.
        self.db.execute('PRAGMA journal_mode=WAL')
        pid, = c.stage(self.db, proposal())['proposal_ids']
        writer = c.connect(self.path)
        self.addCleanup(writer.close)
        read_jobs = c.jobs

        def accept_after_reading_jobs(reader):
            rows = read_jobs(reader)
            c.resolve(writer, pid, True)
            return rows

        self.handler.path = '/api/state'
        with patch.object(c, 'jobs', side_effect=accept_after_reading_jobs):
            self.handler.do_GET()
        status, snapshot = self.handler.send.call_args.args
        self.assertEqual(status, 200)
        self.assertEqual(snapshot['jobs'][0]['research_version'], 1)
        self.assertEqual(snapshot['proposals'][0]['state'], 'pending')
        self.assertFalse(self.db.in_transaction)
        self.handler.do_GET()
        _, refreshed = self.handler.send.call_args.args
        self.assertEqual(refreshed['jobs'][0]['research_version'], 2)
        self.assertEqual(refreshed['proposals'][0]['state'], 'accepted')

    def test_temporary_demo_declines_restore_before_creating_a_copy(self):
        self.handler.server.temporary_demo = True
        self.handler.path = '/api/state'
        self.handler.do_GET()
        self.assertTrue(self.handler.send.call_args.args[1]['temporary_demo'])
        self.handler.path = '/api/restore-copy'
        raw = json.dumps({'sqlite_base64': base64.b64encode(self.db.serialize()).decode()}).encode()
        self.handler.headers = request_headers(self.handler.server, raw)
        self.handler.rfile = io.BytesIO(raw)
        with patch.object(c, 'restore_uploaded_copy') as restore:
            self.handler.do_POST()
            restore.assert_not_called()
        status, response = self.handler.send.call_args.args
        self.assertEqual(status, 400)
        self.assertIn('Demo', response['error'])
        self.assertFalse(list(self.path.parent.glob('restored-*')))

    @patch.dict('os.environ', {'JOBCOCKPIT_TIMEZONE': 'Europe/Berlin'})
    def test_restore_handoff_matches_the_server_deployment(self):
        self.handler.path = '/api/restore-copy'
        active_before = self.path.read_bytes()
        data = json.dumps({'sqlite_base64': base64.b64encode(self.db.serialize()).decode()}).encode()
        self.handler.headers = request_headers(self.handler.server, data)
        for container in (False, True):
            with self.subTest(container=container):
                self.handler.server.container_listener = container
                self.handler.rfile = io.BytesIO(data)
                self.handler.do_POST()
                status, result = self.handler.send.call_args.args
                self.assertEqual(status, 200)
                self.assertEqual(result['start_url'], 'http://127.0.0.1:19877/')
                self.assertTrue(result['active_unchanged'])
                self.assertEqual(self.path.read_bytes(), active_before)
                restored = c.validate_backup(result['path'])
                try:
                    for table in c.SCHEMA:
                        query = 'SELECT * FROM ' + table + ' ORDER BY rowid'
                        self.assertEqual(restored.execute(query).fetchall(),
                                         [tuple(row) for row in self.db.execute(query)])
                finally:
                    restored.close()
                command = shlex.split(result['start_command'])
                if container:
                    self.assertEqual(result['start_mode'], 'container')
                    self.assertEqual(command, [
                        'env', 'JOBCOCKPIT_DB=' + result['filename'], 'JOBCOCKPIT_DB_MODE=existing', 'JOBCOCKPIT_PORT=19877',
                        'docker', 'compose', 'up', '-d', 'app',
                    ])
                else:
                    self.assertEqual(result['start_mode'], 'native')
                    self.assertEqual(command, [
                        sys.executable, '-B', str(c.ROOT / 'cockpit.py'), '--db', result['path'],
                        'serve', '--mode', 'existing', '--port', '19877',
                    ])
