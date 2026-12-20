"""Exercise the English demo with a real temporary database and no network listener."""
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

import cockpit
import product_fixture


class SampleJobsTests(unittest.TestCase):
    def launch(self, args, inspect):
        output = io.StringIO()
        # The fixture normally owns its process and replaces the clock for its lifetime.
        with (
            patch.object(cockpit, 'now'),
            patch.object(cockpit, 'calendar_today'),
            patch.object(cockpit, 'HTTPServer') as listener,
            redirect_stdout(output),
        ):
            server = listener.return_value.__enter__.return_value
            server.server_port = 42100
            server.serve_forever.side_effect = lambda: inspect(server.db)
            product_fixture.main(args)
            listener.assert_called_once_with(('127.0.0.1', 0), product_fixture.FixtureHandler)
            server.serve_forever.assert_called_once()
            self.assertTrue(server.temporary_demo)
        return output.getvalue()

    def test_interactive_demo_starts_in_english_and_removes_its_workspace(self):
        def inspect(db):
            self.path = Path(db.execute('PRAGMA database_list').fetchone()[2])
            self.assertTrue(self.path.is_file())
            self.assertEqual(cockpit.calendar_today().isoformat(), '2026-12-14')
            jobs = cockpit.jobs(db)
            draft, = [job for job in jobs if job['cover_letter_draft']]
            self.assertEqual(draft['selection'], 'saved')
            self.assertGreater(draft['research']['deadline_on'], '2026-12-14')
            self.assertTrue(cockpit.snippets(db))
            due, = [job['personal'] for job in jobs if job['personal']['followup_on'] == '2026-12-14']
            self.assertTrue(due['next_step'])
            self.assertTrue(due['applied_on'])
            self.assertLess(due['applied_on'], due['followup_on'])
            urls = [job['research']['url'] for job in jobs] + [draft['research']['deadline_source_url']]
            urls.extend(s['url'] for proposal in cockpit.proposals(db) for s in proposal['sources'])
            for url in urls:
                self.assertTrue(urlsplit(url).hostname.endswith('.example'), url)

        message = self.launch(['--english'], inspect)
        self.assertIn('http://127.0.0.1:42100/?lang=en', message)
        self.assertFalse(self.path.parent.exists())

    def test_browser_fixture_can_review_hybrid_change_without_losing_plans(self):
        def inspect(db):
            snapshot = {'jobs': cockpit.jobs(db), 'proposals': cockpit.proposals(db)}
            cockpit.add_workspace_history(db, snapshot)
            hybrid = {job['id']: job for job in snapshot['jobs']
                      if 'Hybrid' in cockpit.catalog_metadata(job['research'])['work_model']}
            accepted, = [p for p in snapshot['proposals'] if p['state'] == 'accepted']
            pending, = [p for p in snapshot['proposals'] if p['state'] == 'pending']
            self.assertEqual(set(hybrid), {accepted['job_id'], pending['job_id']})
            self.assertEqual(accepted['before']['work_model'], 'Hybrid')
            before = hybrid[pending['job_id']]
            self.assertTrue(before['personal']['next_step'])
            self.assertIsNone(pending['review_block_reason'])
            cockpit.resolve(db, pending['id'], True)
            after = next(job for job in cockpit.jobs(db) if job['id'] == before['id'])
            self.assertNotEqual(before['research']['work_model'], after['research']['work_model'])
            self.assertEqual(before['personal'], after['personal'])
            self.assertEqual(before['personal_version'], after['personal_version'])

        with tempfile.TemporaryDirectory() as folder:
            info = json.loads(self.launch([folder, 'english'], inspect))
            self.assertEqual(info['base'], 'http://127.0.0.1:42100')
            self.assertEqual(info['build'], cockpit.application_build(cockpit.ROOT))
            self.assertEqual(set(info['assets']), set(cockpit.STATIC_FILES))
