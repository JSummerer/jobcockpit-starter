"""Synthetic-only CLI/SQLite regression tests for deliberate CSV replacement."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import cockpit as c
from test_cockpit import csv_bytes, row


class CSVGuardTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.path = self.root / 'working.sqlite3'
        self.db = c.connect(self.path)
        self.addCleanup(self.db.close)
        c.init(self.db)
        c.import_csv(self.db, csv_bytes([row(checked_on='2026-11-17', evidence='New manual evidence')]))
        self.data = csv_bytes([row('NEW'), row(checked_on='2026-10-01', evidence='')])
        self.input = self.root / 'incoming.csv'
        self.input.write_bytes(self.data)

    def cli(self, *flags, path=None):
        return subprocess.run([sys.executable, str(c.ROOT / 'cockpit.py'), '--db',
                               str(path or self.path), 'import-csv', str(self.input), *flags],
                              input=b'yes\n', capture_output=True, timeout=5)

    def snapshot(self):
        return {t: [tuple(r) for r in self.db.execute('SELECT * FROM ' + t)] for t in c.SCHEMA}

    def test_missing_personal_record_never_makes_a_job_look_new(self):
        with self.db:
            self.db.execute("DELETE FROM personal WHERE job_id='SYN001'")
        original = self.snapshot()
        for action in (c.jobs, c.export_csv):
            with self.subTest(read=action), self.assertRaisesRegex(ValueError, 'Unvollständige Stelle'):
                action(self.db)
            self.assertEqual(self.snapshot(), original)
        for action in (c.csv_import_preview, c.import_csv):
            with self.subTest(action=action), self.assertRaisesRegex(ValueError, 'Unvollständige Stelle'):
                action(self.db, self.data)
            self.assertEqual(self.snapshot(), original)
            self.assertFalse((self.root / 'backups').exists())

    def test_default_noninteractive_conflict_previews_and_aborts_entire_batch(self):
        before = self.path.read_bytes()
        result = self.cli()
        self.assertEqual(result.returncode, 2, result.stderr)
        plan = json.loads(result.stdout)
        self.assertEqual(plan['new_ids'], ['NEW'])
        self.assertEqual(plan['conflicts'][0]['changes']['evidence'],
                         {'current': 'New manual evidence', 'incoming': ''})
        self.assertEqual(plan['conflicts'][0]['changes']['checked_on']['current'], '2026-11-17')
        self.assertNotIn('notes', plan['conflicts'][0]['changes'])
        self.assertEqual(before, self.path.read_bytes())
        self.assertFalse((self.root / 'backups').exists())

    def test_preview_and_explicit_accept_preserve_personal_and_deadline(self):
        with self.db:
            research = json.loads(self.db.execute('SELECT research FROM jobs').fetchone()[0])
            research.update(deadline_on='2026-12-01', deadline_source_url='https://example.org/deadline',
                            deadline_checked_on='2026-11-17', deadline_note='Synthetic deadline')
            self.db.execute('UPDATE jobs SET research=?', (c.dump(research),))
            personal = {**c.jobs(self.db)[0]['personal'], 'cover_letter_draft': 'My draft', 'favorite': 'yes'}
            self.db.execute('UPDATE personal SET payload=?', (c.dump(personal),))
        before = self.snapshot()
        plan = self.cli('--preview')
        self.assertEqual(plan.returncode, 0, plan.stderr)
        self.assertEqual(self.snapshot(), before)
        token = json.loads(plan.stdout)['preview_token']
        result = self.cli('--accept-preview', token)
        self.assertEqual(result.returncode, 0, result.stderr)
        result = json.loads(result.stdout)
        self.assertEqual((result['added'], result['updated']), (1, 1))
        old = c.jobs(self.db)[1]
        self.assertEqual(old['research']['deadline_on'], '2026-12-01')
        self.assertEqual(old['research']['evidence'], '')
        self.assertEqual(old['research_version'], 2)
        self.assertEqual([tuple(r) for r in self.db.execute("SELECT * FROM personal WHERE job_id='SYN001'")], before['personal'])
        saved = c.validate_backup(self.root / 'backups' / result['pre_import_backup'])
        try:
            for table in c.SCHEMA:self.assertEqual(saved.execute('SELECT * FROM '+table).fetchall(), before[table])
        finally:saved.close()

    def test_keep_existing_imports_new_rows_and_reports_skips(self):
        original = c.jobs(self.db)[0]
        result = self.cli('--keep-existing')
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual((report['added'], report['updated'], report['skipped']), (1, 0, 1))
        self.assertEqual(c.jobs(self.db)[1], original)

    def test_mixed_batch_counts_match_records_and_audit(self):
        c.import_csv(self.db, csv_bytes([row('SAME'), row('ABSENT')]))
        before = {job['id']: job for job in c.jobs(self.db)}
        data = csv_bytes([row('SAME', notes='Ignore a personal difference'),
                          row('NEW'), row(title='Updated', notes='Keep the existing note')])
        token = c.csv_import_preview(self.db, data)['preview_token']
        result = c.import_csv(self.db, data, accept_preview=token)
        after = {job['id']: job for job in c.jobs(self.db)}
        for rid in ('SAME', 'ABSENT'):
            self.assertEqual(after[rid], before[rid])
        self.assertEqual(after['NEW']['research_version'], 1)
        self.assertEqual(after['SYN001']['research_version'], 2)
        self.assertEqual(after['SYN001']['research']['title'], 'Updated')
        self.assertEqual(after['SYN001']['personal'], before['SYN001']['personal'])
        audit = json.loads(self.db.execute(
            "SELECT detail FROM audit WHERE action='csv_import' ORDER BY id DESC LIMIT 1").fetchone()[0])
        for key, count in dict(rows=3, added=1, updated=1, unchanged=1).items():
            self.assertEqual(result[key], count)
            self.assertEqual(audit[key], count)
        self.assertEqual(audit['skipped'], 0)
        self.assertEqual(audit['accepted_preview'], token)

    def test_noop_personal_only_change_needs_no_decision_or_write(self):
        self.input.write_bytes(csv_bytes([row(checked_on='2026-11-17', evidence='New manual evidence',
                                             notes='Do not replace', priority='Do not replace')]))
        os.chmod(self.path, 0o640)
        before = self.path.read_bytes()
        result = self.cli()
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o640)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {'rows':1,'added':0,'updated':0,'unchanged':1})
        self.assertIn(b'Betroffene Zeilen: 1', result.stderr)
        preview = self.cli('--preview')
        self.assertEqual(json.loads(preview.stdout)['ignored_personal_rows'], 1)
        self.assertNotIn(b'Do not replace', preview.stdout + preview.stderr)
        self.assertNotIn(b'Private synthetic note', preview.stdout + preview.stderr)
        self.assertEqual(self.path.read_bytes(), before)
        self.assertFalse((self.root / 'backups').exists())

    def test_stale_token_aborts_on_research_version_change(self):
        plan = c.csv_import_preview(self.db, self.data)
        with self.db:
            self.db.execute('UPDATE jobs SET version=version+1')
        before = self.path.read_bytes()
        result = self.cli('--accept-preview', plan['preview_token'])
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertNotEqual(json.loads(result.stdout)['preview_token'], plan['preview_token'])
        self.assertEqual(self.path.read_bytes(), before)
        self.assertFalse((self.root / 'backups').exists())

    def test_stale_token_aborts_when_conflict_disappears(self):
        token = c.csv_import_preview(self.db, self.data)['preview_token']
        c.import_csv(self.db, self.data, accept_preview=token)
        before = self.path.read_bytes()
        result = self.cli('--accept-preview', token)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(json.loads(result.stdout)['conflicts'], [])
        self.assertEqual(self.path.read_bytes(), before)

    def test_token_binds_exact_input_and_target(self):
        plan = c.csv_import_preview(self.db, self.data)
        self.input.write_bytes(self.data + b'\n')  # Same parsed rows, different file bytes.
        self.assertEqual(self.cli('--accept-preview', plan['preview_token']).returncode, 2)
        other = self.root / 'other.sqlite3'
        c.backup(self.db, other)
        self.input.write_bytes(self.data)
        before = other.read_bytes()
        self.assertEqual(self.cli('--accept-preview', plan['preview_token'], path=other).returncode, 2)
        self.assertEqual(other.read_bytes(), before)

    def test_new_target_preview_never_creates_then_can_import(self):
        target = self.root / 'new-dir' / 'new.sqlite3'
        result = self.cli('--preview', path=target)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(target.parent.exists())
        token = json.loads(result.stdout)['preview_token']
        other = self.root / 'another-new.sqlite3'
        self.assertEqual(self.cli('--accept-preview', token, path=other).returncode, 2)
        self.assertFalse(other.exists())
        result = self.cli('--accept-preview', token, path=target)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)['added'], 2)

    def test_locked_writer_fails_without_backup_or_partial_changes(self):
        other = c.connect(self.path)
        try:
            other.execute('BEGIN IMMEDIATE')
            self.db.execute('PRAGMA busy_timeout=10')
            with self.assertRaises(sqlite3.OperationalError):
                c.import_csv(self.db, self.data, keep_existing=True)
            self.assertEqual(len(c.jobs(self.db)), 1)
            self.assertFalse((self.root / 'backups').exists())
        finally:other.rollback();other.close()

    def test_backup_failure_and_later_write_failure_roll_back_entire_batch(self):
        before = self.snapshot()
        token = c.csv_import_preview(self.db, self.data)['preview_token']
        with patch('cockpit.backup', side_effect=OSError('Synthetic disk full')):
            with self.assertRaises(OSError):c.import_csv(self.db, self.data, accept_preview=token)
        self.assertEqual(self.snapshot(), before)
        with patch('cockpit.log', side_effect=ValueError('Synthetic late failure')):
            with self.assertRaises(ValueError):c.import_csv(self.db, self.data, accept_preview=token)
        self.assertEqual(self.snapshot(), before)

    def test_writer_cannot_change_state_during_backup_in_delete_and_wal_modes(self):
        for mode in ('DELETE', 'WAL'):
            with self.subTest(mode=mode):
                self.db.execute('PRAGMA journal_mode='+mode)
                token = c.csv_import_preview(self.db, self.data)['preview_token']
                real_backup = c.backup
                def check_locked(source, destination):
                    competing = c.connect(self.path)
                    competing.execute('PRAGMA busy_timeout=10')
                    try:
                        with self.assertRaises(sqlite3.OperationalError):
                            with competing:competing.execute('UPDATE jobs SET version=version+1')
                    finally:competing.close()
                    return real_backup(source, destination)
                with patch('cockpit.backup', side_effect=check_locked):
                    c.import_csv(self.db, self.data, accept_preview=token)
                # Prepare another actual replacement for the next mode.
                self.data = csv_bytes([row(title='Next replacement')])

    def test_state_change_after_cli_preflight_rechecked_before_any_write(self):
        real_connect = c.connect
        token = c.csv_import_preview(self.db, self.data)['preview_token']
        def intervening_connect(path):
            with self.db:self.db.execute('UPDATE jobs SET version=version+1')
            return real_connect(path)
        argv = ['cockpit.py','--db',str(self.path),'import-csv',str(self.input),'--accept-preview',token]
        with patch.object(sys, 'argv', argv), patch('cockpit.connect', side_effect=intervening_connect):
            with self.assertRaises(c.CSVImportConflict):c.main()
        self.assertEqual(len(c.jobs(self.db)), 1)
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM imports').fetchone()[0], 1)
        self.assertFalse((self.root / 'backups').exists())

    def test_schema1_conflict_and_noop_do_not_migrate_but_accept_is_atomic(self):
        with self.db:
            self.db.execute('DROP TABLE snippets')
            self.db.execute('PRAGMA user_version=1')
        before = self.path.read_bytes()
        result = self.cli()
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(self.path.read_bytes(), before)
        self.assertFalse((self.root / 'backups').exists())
        token = json.loads(result.stdout)['preview_token']
        # Neither a schema-1 no-op nor keeping all conflicting rows should migrate.
        original_input = self.input.read_bytes()
        self.input.write_bytes(csv_bytes([row(checked_on='2026-11-17', evidence='New manual evidence')]))
        self.assertEqual(self.cli().returncode, 0)
        self.input.write_bytes(csv_bytes([row()]))
        self.assertEqual(self.cli('--keep-existing').returncode, 0)
        self.assertEqual(self.path.read_bytes(), before)
        self.assertFalse((self.root / 'backups').exists())
        self.input.write_bytes(original_input)
        with patch('cockpit.log', side_effect=ValueError('Synthetic write failure')):
            with self.assertRaises(ValueError):c.import_csv(self.db, self.data, accept_preview=token)
        self.assertEqual(self.db.execute('PRAGMA user_version').fetchone()[0], 1)
        self.assertEqual(self.path.read_bytes(), before)
        result = self.cli('--accept-preview', token)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.db.execute('PRAGMA user_version').fetchone()[0], 2)
        saved = c.validate_backup(self.root/'backups'/json.loads(result.stdout)['pre_import_backup'])
        try:self.assertEqual(saved.execute('PRAGMA user_version').fetchone()[0], 1)
        finally:saved.close()

    def test_same_id_other_employer_url_and_added_on_are_conflicts(self):
        data = csv_bytes([row(employer='Other employer', url='https://example.org/other', added_on='2026-10-01')])
        plan = c.csv_import_preview(self.db, data)
        self.assertTrue({'employer', 'url', 'added_on', 'checked_on', 'evidence'} <= set(plan['conflicts'][0]['changes']))
        with self.assertRaises(c.CSVImportConflict):c.import_csv(self.db, data)

    def test_personal_change_after_preview_is_preserved_without_invalidating_research(self):
        token = c.csv_import_preview(self.db, self.data)['preview_token']
        personal = {**c.jobs(self.db)[0]['personal'], 'notes': 'Newest personal note'}
        c.save_personal(self.db, 'SYN001', personal, 1)
        c.import_csv(self.db, self.data, accept_preview=token)
        self.assertEqual(c.jobs(self.db)[1]['personal'], personal)


if __name__ == '__main__':unittest.main()
