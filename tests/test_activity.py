"""Job history through the local HTTP handlers and synthetic SQLite files."""
import io
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import cockpit as c
from test_cockpit import csv_bytes, proposal, request_headers, row


class ActivityTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name, 'synthetic.sqlite3')
        self.db = c.connect(self.path)
        self.addCleanup(self.db.close)
        c.init(self.db)
        self.handler = c.Handler.__new__(c.Handler)
        self.handler.server = SimpleNamespace(
            db=self.db, expected_host='127.0.0.1:19877', token='synthetic',
            application_build=c.application_build(c.ROOT),
        )
        self.handler.send = Mock()

    def request(self, path='/api/state', body=None, status=200):
        self.handler.path = path
        self.handler.headers = request_headers(self.handler.server)
        self.handler.headers['X-Cockpit-Token'] = self.handler.server.token
        self.handler.send.reset_mock()
        if body is None:
            self.handler.do_GET()
        else:
            raw = c.dump(body).encode()
            self.handler.rfile = io.BytesIO(raw)
            self.handler.headers = request_headers(self.handler.server, raw)
            self.handler.do_POST()
        actual, result = self.handler.send.call_args.args
        self.assertEqual(actual, status)
        return json.loads(c.dump(result).encode())

    def test_manual_id_can_be_read_back_but_never_reused_or_chosen_from_another_namespace(self):
        fields = {k: row()[k] for k in c.MANUAL_FIELDS}
        request = {'fields': fields, 'local_id': 'LOCAL-0123456789ABCDEF'}
        for invalid in ['SYN001', 'LOCAL-', '', 'local-a', 'LOCAL-1234567890ABCDEF\n', 1]:
            self.request('/api/manual', dict(request, local_id=invalid), status=400)
        self.assertEqual(self.request()['jobs'], [])
        self.assertEqual(self.request('/api/manual', request), {'created': True, 'id': request['local_id']})
        before = self.request()['jobs']
        self.request('/api/manual', dict(request, fields=dict(fields, title='Different')), status=409)
        self.assertEqual(self.request()['jobs'], before)
        self.assertEqual(before[0]['id'], request['local_id'])

    def test_correction_confirmation_is_bound_to_the_compared_research_version(self):
        fields = {k: row()[k] for k in c.MANUAL_FIELDS}
        first = self.request('/api/manual', {'fields': fields})['id']
        other = self.request('/api/manual', {'fields': dict(fields, employer='Second', title='Role', url='')})['id']
        change = {'id': other, 'version': 1, 'patch': {k: fields[k] for k in ['employer','title','url']},
                  'reason': 'Example'}
        self.request('/api/correct-research', change, status=409)
        self.request('/api/correct-research', {'id': first, 'version': 1, 'patch': {'location': 'New place'},
                                             'reason': 'Independent edit'})
        change.update(confirmed_duplicates=[first], confirmed_versions={first: 1})
        matches = self.request('/api/correct-research', change, status=409)['duplicates']
        self.assertEqual(matches[0]['research_version'], 2)
        change.update(confirmed_versions={first: 2})
        self.assertEqual(self.request('/api/correct-research', change)['version'], 2)

    def test_manual_order_survives_same_second_captures_and_bounded_activity(self):
        ids = ['LOCAL-' + letter * 16 for letter in 'ABCD']
        with patch.object(c, 'now', return_value='2026-11-16T08:00:00+00:00'):
            for rid in ids:
                fields = {k: row()[k] for k in c.MANUAL_FIELDS}
                fields.update(title=rid, url='')
                self.request('/api/manual', {'fields': fields, 'local_id': rid})
            for version in range(1, c.ACTIVITY_LIMIT + 1):
                self.request('/api/selection', {'id': ids[-1], 'version': version,
                                               'decision': 'saved' if version % 2 else 'undecided'})
        jobs = self.request()['jobs']
        self.assertEqual([(j['id'], j['manual_create_seq']) for j in jobs], list(zip(ids, range(1, 5))))
        self.assertEqual([e['action'] for e in jobs[-1]['activity']], ['selection_save'] * c.ACTIVITY_LIMIT)
        self.assertNotIn('manual_create_seq', c.jobs(self.db)[0])
        self.assertNotIn('manual_create_seq', self.request('/api/research-context?id=' + ids[0])['jobs'][0])
        with self.db:
            c.log(self.db, 'manual_create', ids[0], '{}')
        self.assertNotIn('manual_create_seq', self.request()['jobs'][0], 'Ambiguous creation records')

    def test_only_changed_names_and_decisions_survive_same_second_writes(self):
        timestamp = '2026-11-20T14:00:00+00:00'
        fields = {k: row()[k] for k in c.MANUAL_FIELDS}
        with patch.object(c, 'now', return_value=timestamp):
            rid = self.request('/api/manual', {'fields': fields})['id']
            job, = self.request()['jobs']
            data = dict(job['personal'], notes='private\n', application_status='free private status')
            save = {'id': rid, 'personal': data, 'version': 1, 'cover_letter_draft': 'private draft'}
            self.assertEqual(self.request('/api/personal', save), {'id': rid, 'version': 2, 'event': {
                'at': timestamp, 'action': 'personal_save', 'seq': 2,
                'fields': ['application_status', 'notes', 'cover_letter_draft'],
            }})
            self.request('/api/personal', save, status=409)
            self.request('/api/personal', dict(save, version=2))
            self.request('/api/personal', dict(save, version=3, cover_letter_draft=''))
            for version, decision in enumerate(('pass', 'saved', 'undecided'), start=4):
                body = {'id': rid, 'version': version, 'decision': decision}
                receipt = self.request('/api/selection', body)
                self.assertEqual(receipt.pop('event'), {
                    'action': 'selection_save', 'decision': decision, 'at': timestamp, 'seq': version + 1,
                })
                self.assertEqual(receipt, dict(body, version=version + 1))
                self.request('/api/selection', body, status=409)
        snapshot = self.request()
        self.assertEqual(snapshot['active_database']['path'], str(self.path.resolve()))
        self.assertEqual(snapshot['application_build'], self.handler.server.application_build)
        events = snapshot['jobs'][0]['activity']
        expected = [
            {'action': 'manual_create'},
            {'action': 'personal_save', 'fields': ['application_status', 'notes', 'cover_letter_draft']},
            {'action': 'personal_save', 'fields': []},
            {'action': 'personal_save', 'fields': ['cover_letter_draft']},
            *({'action': 'selection_save', 'decision': d} for d in ('pass', 'saved', 'undecided')),
        ]
        self.assertEqual(events, [dict(item, at=timestamp, seq=i)
                                  for i, item in enumerate(expected, 1)][::-1])
        details = [json.loads(r[0]) for r in self.db.execute('SELECT detail FROM audit ORDER BY id')]
        self.assertNotIn('private', c.dump(details).lower())
        self.assertEqual(details[1:], [{k: v for k, v in item.items() if k != 'action'}
                                       for item in expected[1:]])

    def test_only_real_letter_changes_order_current_drafts_beyond_the_short_history(self):
        c.import_csv(self.db, csv_bytes([row('A'), row('B'), row('C')]))
        personal = self.request()['jobs'][0]['personal']

        def save(rid, version, draft=None, **changes):
            body = {'id': rid, 'version': version, 'personal': dict(personal, **changes)}
            if draft is not None:
                body['cover_letter_draft'] = draft
            return self.request('/api/personal', body)['event']

        with patch.object(c, 'now', return_value='2026-11-16T08:00:00+00:00'):
            save('B', 1, 'First')
            older = save('A', 1, 'Other')
            latest = save('B', 2, 'Second')
            for version in range(3, 3 + c.ACTIVITY_LIMIT):
                event = save('B', version, 'Second', notes=str(version))
                self.assertEqual(event['fields'], ['notes'])
            save('A', 2, followup_on='2026-11-17')
            save('A', 3)  # Undo the follow-up.
            with self.db:
                c.log(self.db, 'personal_save', 'A', '{"fields":["cover_letter_draft","unknown"]}')
                c.log(self.db, 'personal_save', 'A', 'Legacy save')
        a, b, empty = self.request()['jobs']
        self.assertEqual(a['last_draft_seq'], older['seq'])
        self.assertEqual(b['last_draft_seq'], latest['seq'])
        self.assertGreater(b['last_draft_seq'], a['last_draft_seq'])
        self.assertEqual([e['fields'] for e in b['activity']], [['notes']] * c.ACTIVITY_LIMIT)
        self.assertNotIn('last_draft_seq', empty)
        self.assertNotIn('last_draft_seq', c.jobs(self.db)[0])
        self.assertNotIn('last_draft_seq', self.request('/api/research-context?id=A')['jobs'][0])
        save('B', b['personal_version'], '')
        self.assertNotIn('last_draft_seq', self.request()['jobs'][1])

    def test_legacy_or_unreadable_details_do_not_disclose_data_or_infer_events(self):
        c.import_csv(self.db, csv_bytes([row()]))
        with self.db:
            c.log(self.db, 'personal_save', 'SYN001', 'Persönliche Felder lokal gespeichert')
            c.log(self.db, 'selection_save', 'SYN001', 'Persönliche Auswahl gespeichert')
            c.log(self.db, 'selection_save', 'SYN001', '{"decision":"PRIVATE"}')
            c.log(self.db, 'personal_save', 'SYN001', '{"fields":["notes","PRIVATE"]}')
            c.log(self.db, 'personal_save', 'SYN001', '{"fields":[{}]}')
            c.log(self.db, 'personal_save', 'SYN001', '{"fields":[],"fields":["notes"]}')
            self.db.execute("INSERT INTO audit(occurred_at,action,job_id,detail) "
                            "VALUES (?, 'personal_save', 'SYN001', CAST(x'ff' AS TEXT))", (c.now(),))
            self.db.execute("INSERT INTO audit(occurred_at,action,job_id,detail) "
                            "VALUES ('PRIVATE','manual_create','SYN001','')")
        events = self.request()['jobs'][0]['activity']
        self.assertEqual([e['action'] for e in events], ['personal_save'] * 4 +
                         ['selection_save'] * 2 + ['personal_save'])
        self.assertTrue(all(set(e) == {'seq', 'action', 'at'} for e in events))

    def test_history_is_limited_per_job_and_absent_from_non_ui_paths(self):
        c.import_csv(self.db, csv_bytes([row(f'SYN{index:03}') for index in range(300)]))
        for version in range(1, 11):
            c.save_selection(self.db, {'id': 'SYN001', 'version': version,
                                       'decision': 'saved' if version % 2 else 'pass'})
        c.save_personal(self.db, 'SYN000', c.jobs(self.db)[0]['personal'], 1, cover_letter_draft='')
        statements = []
        self.db.set_trace_callback(statements.append)
        jobs = self.request()['jobs']
        self.db.set_trace_callback(None)
        self.assertEqual(sum('from audit' in q.lower() for q in statements), 1)
        self.assertEqual(jobs[0]['activity'][0]['fields'], [])
        self.assertEqual([e['seq'] for e in jobs[1]['activity']], list(range(11, 3, -1)))
        self.assertTrue(all(job['activity'] == [] for job in jobs[2:]))
        self.assertNotIn('activity', c.jobs(self.db)[0])
        self.assertNotIn('activity', self.request('/api/research-context?id=SYN001')['jobs'][0])
        self.assertNotIn(b'selection_save', c.export_csv(self.db))

    def test_before_values_capture_actual_changes_and_survive_later_writes_and_restore(self):
        old = '  Hybrid\nErst nach Einarbeitung.  '
        evidence = 'Earlier evidence ' * 1000
        c.import_csv(self.db, csv_bytes([row(work_model=old, checked_on='2026-11-01', evidence=evidence)]))
        first = proposal(work_model='Drei Bürotage', title=row()['title'], hours='38 h')
        for document in (first, proposal(version=2, work_model='Remote')):
            pid, = self.request('/api/proposals', document)['proposal_ids']
            self.assertNotIn('before', self.request()['proposals'][0])
            self.assertEqual(self.request('/api/resolve', {'id': pid, 'accept': True}), {
                'state': 'accepted', 'proposal_id': pid, 'job_id': 'SYN001',
                'base_version': pid, 'research_version': pid + 1,
            })
        c.correct_research(self.db, 'SYN001', 3, {'work_model': 'Vor Ort'}, 'Synthetic correction')
        expected = [{'work_model': 'Drei Bürotage'}, {'work_model': old, 'hours': '', 'checked_on': '2026-11-01'}]
        snapshot = self.request()
        self.assertEqual([p['before'] for p in snapshot['proposals']], expected)
        self.assertEqual(snapshot['jobs'][0]['activity'], [])
        self.assertNotIn('before', c.proposals(self.db)[0])
        self.assertNotIn('before', self.request('/api/research-context?id=SYN001')['jobs'][0])
        audit = self.db.execute("SELECT detail FROM audit WHERE action='proposal_accepted' ORDER BY id DESC")
        self.assertEqual([json.loads(r[0])['before'] for r in audit], expected)
        backup = self.path.with_name('backup.sqlite3')
        restored = self.path.with_name('restored.sqlite3')
        c.backup(self.db, backup)
        c.restore(backup, restored)
        copy = c.connect(restored)
        self.addCleanup(copy.close)
        self.handler.server.db = copy
        self.assertEqual(self.request()['proposals'], snapshot['proposals'])

    def test_no_before_on_new_rejected_legacy_mismatched_or_ambiguous_proposals(self):
        c.import_csv(self.db, csv_bytes([row()]))
        new = proposal('NEW', 0, employer='Other', title='New role', url='https://example.org/new', evidence='New')
        for document, accept in ((new, True), (proposal(), False), (proposal(), True)):
            pid, = c.stage(self.db, document)['proposal_ids']
            c.resolve(self.db, pid, accept)
        accepted, rejected, created = self.request()['proposals']
        self.assertNotIn('before', created)
        self.assertNotIn('before', rejected)
        self.assertEqual(accepted['before'], {'title': row()['title']})
        valid = {'proposal_id': pid, 'base_version': 1, 'before': {'title': 'Earlier'}}
        for rid, detail in (
            ('SYN001', {'proposal_id': pid}), ('NEW', valid),
            ('SYN001', dict(valid, proposal_id=pid + 1)), ('SYN001', dict(valid, base_version=True)),
            ('SYN001', dict(valid, before={'notes': 'PRIVATE'})),
            ('SYN001', dict(valid, before={'work_model': 'Not in patch'})),
            ('SYN001', dict(valid, before={'title': accepted['patch']['title']})),
            ('SYN001', dict(valid, before={'title': '\ud800'})),
        ):
            with self.subTest(rid=rid, detail=detail):
                with self.db:
                    self.db.execute('UPDATE audit SET job_id=?,detail=? WHERE id=(SELECT MAX(id) FROM audit)',
                                    (rid, json.dumps(detail)))
                self.assertNotIn('before', self.request()['proposals'][0])
        with self.db:
            c.log(self.db, 'proposal_accepted', 'SYN001', c.dump(valid))
            c.log(self.db, 'proposal_accepted', 'SYN001', c.dump(dict(valid, before={'title': 'Other'})))
        self.assertNotIn('before', self.request()['proposals'][0])

    def stage_duplicate(self):
        c.import_csv(self.db, csv_bytes([
            row(checked_on='2026-11-01', evidence='Original', work_model='Vor Ort'),
            row('OTHER', title='Other', employer='Other', url='https://example.org/other'),
        ]))
        document = proposal('AGENT-NEW', 0, employer='Different name', title='Other wording',
                            url='https://example.org/job', evidence='New report', checked_on='2026-11-15',
                            work_model='Hybrid · 3 Bürotage', location='Mainz', hours='', deadline_on='2026-11-20',
                            deadline_source_url='https://example.org/job', deadline_checked_on='2026-11-15',
                            deadline_note='Portal until noon')
        pid, = self.request('/api/proposals', document)['proposal_ids']
        return {'id': pid, 'new_id': 'AGENT-NEW', 'target_id': 'SYN001', 'version': 1,
                'fields': ['work_model', 'deadline_on', 'evidence']}

    def test_same_role_stages_only_selected_existing_id_changes_and_protects_personal(self):
        body = self.stage_duplicate()
        original, = self.request()['proposals']
        match, = original['duplicates']
        self.assertEqual(match['research_version'], 1)
        self.assertCountEqual(match['update_fields'], ['work_model', 'location', 'evidence', 'deadline_on'])
        job = c.jobs(self.db)[1]
        c.save_personal(self.db, 'SYN001', dict(job['personal'], notes='Do not copy'), 1, 'Letter', True)
        protected = c.jobs(self.db)
        receipt = self.request('/api/proposal-as-update', body)
        self.assertEqual(receipt, {'original_id': 1, 'proposal_id': 2, 'state': 'pending',
                                   'job_id': 'SYN001', 'base_version': 1})
        self.request('/api/proposal-as-update', body, 409)
        self.assertEqual(c.jobs(self.db), protected)
        change, previous = self.request()['proposals']
        self.assertEqual((change['original_id'], previous['update_id']), (1, 2))
        self.assertEqual((change['state'], previous['state']), ('pending', 'rejected'))
        self.assertEqual(change['sources'], original['sources'])
        self.assertEqual(change['rationale'], original['rationale'])
        self.assertEqual(previous['patch'], original['patch'])
        self.assertEqual(set(change['patch']), {'work_model', 'checked_on', 'evidence', *c.DEADLINE})
        self.assertEqual(change['patch']['checked_on'], '')
        for value in ('Original', 'New report', '2026-11-01'):
            self.assertIn(value, change['patch']['evidence'])
        self.request('/api/resolve', {'id': 1, 'accept': True}, 400)
        self.request('/api/resolve', {'id': 2, 'accept': True})
        other, current = c.jobs(self.db)
        self.assertEqual(other, protected[0])
        self.assertEqual(current, dict(protected[1], research_version=2,
                                       research={**protected[1]['research'], **change['patch']}))
        change, previous = self.request()['proposals']
        self.assertEqual(change['before']['work_model'], 'Vor Ort')
        self.assertNotIn('Letter', c.dump(change))
        self.assertNotIn('Do not copy', c.dump(change))

    def test_reassignment_refuses_invalid_or_stale_matches_and_rolls_back_both_steps(self):
        body = self.stage_duplicate()
        before = self.request()['proposals']
        for invalid in ([], ['notes'], ['employer'], ['url'], ['checked_on'], ['deadline_note'],
                        ['hours'], ['work_model', 'work_model'], [0], [[]], 'evidence'):
            self.request('/api/proposal-as-update', dict(body, fields=invalid), 400)
        self.request('/api/proposal-as-update', dict(body, target_id='OTHER'), 400)
        self.request('/api/proposal-as-update', dict(body, new_id='WRONG'), 409)
        self.request('/api/proposal-as-update', dict(body, version=2), 409)
        self.db.execute("""CREATE TRIGGER interrupt_link BEFORE INSERT ON audit
                        WHEN NEW.action='proposal_as_update' BEGIN SELECT RAISE(FAIL,'interrupted'); END""")
        self.request('/api/proposal-as-update', body, 400)
        self.assertEqual(self.request()['proposals'], before)
        self.db.execute('DROP TRIGGER interrupt_link')
        c.stage(self.db, proposal(hours='Other pending update'))
        self.request('/api/proposal-as-update', body, 409)
        self.assertEqual([p['state'] for p in self.request()['proposals']], ['pending', 'pending'])
        c.resolve(self.db, 2, True)
        self.request('/api/proposal-as-update', body, 409)
        stale = {'id': body['id'], 'accept': True, 'confirmed_duplicates': ['SYN001'],
                 'confirmed_versions': {'SYN001': 1}}
        warning = self.request('/api/resolve', stale, 409)
        self.assertEqual(warning['duplicates'][0]['research_version'], 2)
        self.assertEqual(self.request()['proposals'][1]['state'], 'pending')

    def test_duplicate_catalog_is_read_once_and_matches_single_decision_checks(self):
        c.import_csv(self.db, csv_bytes([row('SYN'+str(i), title='Role '+str(i),
                                              url='https://example.org/'+str(i)) for i in range(80)]))
        entries = [proposal('SYN'+str(i), url='https://example.org/65/',
                            title=' Role  66 ')['proposals'][0] for i in range(50)]
        c.stage(self.db, {'schema_version': 1, 'proposals': entries})
        statements = []
        self.db.set_trace_callback(statements.append)
        pending = c.proposals(self.db)
        self.db.set_trace_callback(None)
        self.assertEqual(sum('FROM jobs ORDER BY id' in q for q in statements), 1)
        for item in pending:
            self.assertEqual([m['id'] for m in item['duplicates']], ['SYN65', 'SYN66'])
            self.assertEqual([m['reasons'] for m in item['duplicates']],
                             [['gleicher Anzeigenlink'], ['gleicher Arbeitgeber und Titel']])

    def test_activity_and_selection_share_one_read_snapshot(self):
        self.db.execute('PRAGMA journal_mode=WAL')
        c.import_csv(self.db, csv_bytes([row()]))
        writer = c.connect(self.path)
        self.addCleanup(writer.close)
        get_jobs = c.jobs

        def save_after_job_read(reader):
            jobs = get_jobs(reader)
            c.save_selection(writer, {'id': 'SYN001', 'version': 1, 'decision': 'pass'})
            return jobs

        with patch.object(c, 'jobs', side_effect=save_after_job_read):
            job, = self.request()['jobs']
        self.assertEqual(job['selection'], 'undecided')
        self.assertEqual(job['activity'], [])
        fresh, = self.request()['jobs']
        self.assertEqual(fresh['selection'], 'pass')
        self.assertEqual(fresh['activity'][0]['decision'], 'pass')

    def test_audit_failure_rolls_back_personal_and_research_writes(self):
        c.import_csv(self.db, csv_bytes([row()]))
        pid, = c.stage(self.db, proposal())['proposal_ids']
        before = self.request()
        with patch.object(c, 'log', side_effect=RuntimeError('synthetic')):
            with self.assertRaises(RuntimeError):
                c.resolve(self.db, pid, True)
            with self.assertRaises(RuntimeError):
                c.save_selection(self.db, {'id': 'SYN001', 'version': 1, 'decision': 'pass'})
        self.assertEqual(self.request(), before)
