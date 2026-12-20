import csv
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import cockpit as c
from test_cockpit import approved_csv_import, csv_bytes, proposal, row


def csv_request(rows, headers=None):
    if headers is None:
        optional = sorted(set().union(*rows) - set(c.INTAKE_CSV_REQUIRED))
        headers = [*c.INTAKE_CSV_REQUIRED, *optional]
    stream = io.StringIO(newline='')
    writer = csv.DictWriter(stream, fieldnames=headers)
    writer.writeheader()
    writer.writerows(rows)
    return {'format':'csv','text':stream.getvalue()}


def csv_entry(rid='SYN001', version=1, **changes):
    return {'id':rid,'base_version':str(version),'source_url':'https://example.org/job',
            'checked_at':'2025-08-22','source_note':'Original source, synthetic fixture',
            'rationale':'Importer captured an actual historical date in this synthetic fixture',
            **changes}


def json_request(document):
    return {'format':'json','text':json.dumps(document)}


def new_proposal(rid, url):
    return proposal(rid,0,employer='Synthetic applicant employer',title='Synthetic posting',
                    url=url,evidence='Synthetic source details')


class IntakeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.path = self.root/'synthetic.sqlite3'
        self.db = c.connect(self.path)
        self.addCleanup(self.db.close)
        c.init(self.db)

    def seed(self):
        c.import_csv(self.db,csv_bytes([row(checked_on='2025-08-01',added_on='2025-07-20',
                                           evidence='Earlier source evidence',salary='Keep salary',
                                           fit='Synthetic excluded assessment')]))
        return c.export_research(self.db)['jobs'][0]['base_fingerprint']

    def test_csv_preview_nonwriting_and_exact_effective_patch(self):
        fingerprint = self.seed()
        request = csv_request([csv_entry(base_fingerprint=fingerprint, title='Research, updated',
                                         salary='   ', evidence='New quote "example"\nNext line')])
        request['text'] = '\ufeff'+request['text']
        before = self.path.read_bytes()
        preview = c.intake_preview(self.db,request)
        self.assertEqual(self.path.read_bytes(),before)
        self.assertTrue(preview['ready_to_stage'])
        self.assertEqual(preview['proposal_id_floor'],0)
        change = preview['rows'][0]
        self.assertEqual(change['changes']['title'],{'current':'Synthetic Coordinator','incoming':'Research, updated'})
        self.assertEqual(change['changes']['checked_on'],{'current':'2025-08-01','incoming':''})
        self.assertNotIn('salary',change['staged_patch'])
        self.assertNotIn('Synthetic excluded assessment',c.dump(preview))
        self.assertNotIn('Private synthetic note',c.dump(preview))
        self.assertIn('Earlier source evidence',change['staged_patch']['evidence'])
        self.assertIn('2025-08-01',change['staged_patch']['evidence'])
        personal_before = [tuple(r) for r in self.db.execute('SELECT * FROM personal')]
        jobs_before = [tuple(r) for r in self.db.execute('SELECT * FROM jobs')]
        receipt = c.intake_stage(self.db,{**request,'preview_token':preview['preview_token']})
        self.assertEqual([tuple(r) for r in self.db.execute('SELECT * FROM jobs')],jobs_before)
        self.assertEqual([tuple(r) for r in self.db.execute('SELECT * FROM personal')],personal_before)
        pending = c.proposals(self.db)[0]
        self.assertEqual(pending['patch'],change['staged_patch'])
        self.assertEqual(pending['sources'],change['sources'])
        c.resolve(self.db,receipt['proposal_ids'][0],True)
        research = c.jobs(self.db)[0]['research']
        self.assertEqual(research['salary'],'Keep salary')
        self.assertEqual(research['added_on'],'2025-07-20')
        self.assertEqual(research['checked_on'],'')
        self.assertEqual(research['evidence'],change['staged_patch']['evidence'])
        self.assertEqual([tuple(r) for r in self.db.execute('SELECT * FROM personal')],personal_before)

    def test_csv_rejects_nonresearch_or_invalid_cells(self):
        candidate = csv_entry('AGENT-NEW',0,employer='Synthetic',title='Role',url='https://example.org/new',
                              evidence='Synthetic evidence')
        requests = {
            'duplicate ids':csv_request([candidate,candidate]),
            'duplicate headers':csv_request([candidate],[*candidate,'id']),
            'too many rows':csv_request([{**candidate,'id':f'NEW-{index}'} for index in range(101)]),
            'unchecked':csv_request([{**candidate,'checked_at':''}]),
            'year zero':csv_request([{**candidate,'checked_at':'0000-08-22'}]),
            'month padding':csv_request([{**candidate,'checked_at':'2025-8-22'}]),
            'non-leap year':csv_request([{**candidate,'checked_at':'2025-02-29'}]),
            'future':csv_request([{**candidate,'checked_at':'2999-08-22'}]),
            'nonnumeric source port':csv_request([{**candidate,'source_url':'https://example.org:port/original'}]),
            'out-of-range source port':csv_request([{**candidate,'source_url':'https://example.org:65536/original'}]),
            'space in source authority':csv_request([{**candidate,'source_url':'https://exam ple.org/original'}]),
            'nondecimal version':csv_request([{**candidate,'base_version':'0.0'}]),
            'size limit':{'format':'csv','text':'ä'*c.MAX_INTAKE_BYTES},
            'stray quote':{'format':'csv','text':csv_request([candidate])['text'].replace('Synthetic,','Syn"thetic,')},
            'unclosed quote':{'format':'csv','text':csv_request([candidate])['text']+'"never closes'},
        }
        for key in (*c.PERSONAL,'favorite','declined','selection','decision','cover_letter_draft','checked_on','added_on','unknown'):
            requests[key] = csv_request([{**candidate,key:'Should not be staged'}])
        before = self.path.read_bytes()
        for name,request in requests.items():
            with self.subTest(name=name),self.assertRaises(ValueError):
                c.intake_preview(self.db,request)
        with self.assertRaisesRegex(ValueError,'Tatsächlichen historischen Quellen-Prüftag'):
            c.intake_preview(self.db,requests['unchecked'])
        self.assertEqual(self.path.read_bytes(),before)

    def test_json_updates_can_bind_multiple_sources_to_the_exported_content(self):
        fingerprint = self.seed()
        document = proposal(hours='30–35 hours')
        entry = document['proposals'][0]
        entry['sources'].append({'url':'https://example.org/hours','checked_at':'2025-08-03','note':'Contract'})
        # Existing JSON stays readable and explicitly reports its limited check.
        self.assertEqual(c.check_proposal(self.db,document)['version_only_ids'], ['SYN001'])
        self.assertTrue(c.intake_preview(self.db,json_request(document))['rows'][0]['version_only'])
        document['schema_version'] = 2
        entry['base_fingerprint'] = fingerprint
        request = json_request(document)
        preview = c.intake_preview(self.db,request)
        self.assertTrue(preview['ready_to_stage'])
        self.assertFalse(preview['rows'][0]['version_only'])
        self.assertEqual(c.check_proposal(self.db,document)['version_only_ids'], [])

        other = c.connect(self.root / 'other.sqlite3')
        self.addCleanup(other.close)
        c.import_csv(other,csv_bytes([row(title='Different job at the same ID and version')]))
        before = other.total_changes
        report = c.check_proposal(other,document)
        self.assertFalse(report['ready_to_stage'])
        self.assertEqual(report['proposals'][0]['issues'], ['mismatched_base_fingerprint'])
        self.assertFalse(c.intake_preview(other,request)['ready_to_stage'])
        with self.assertRaises(c.IntakeConflict):
            c.intake_stage(other,{**request,'preview_token':preview['preview_token']})
        with self.assertRaisesRegex(ValueError,'base_fingerprint'):
            c.stage(other,document)
        self.assertEqual(other.total_changes,before)
        self.assertEqual(c.proposals(other),[])

        current = c.jobs(self.db)[0]
        c.save_personal(self.db,current['id'],{**current['personal'],'notes':'Keep this note'},current['personal_version'])
        self.assertEqual(c.intake_preview(self.db,request)['preview_token'],preview['preview_token'])
        result = c.stage(self.db,document)
        self.assertEqual(c.proposals(self.db)[0]['sources'],entry['sources'])
        c.resolve(self.db,result['proposal_ids'][0],True)
        saved = c.jobs(self.db)[0]
        self.assertEqual(saved['personal']['notes'],'Keep this note')
        self.assertEqual(saved['research']['hours'],'30–35 hours')
        self.assertNotIn('base_fingerprint',saved['research'])

    def test_json_version_two_rejects_mixed_contracts_and_missing_or_invalid_bases(self):
        fingerprint = self.seed()
        doc = proposal(hours='30')
        item = doc['proposals'][0]
        item['base_fingerprint'] = fingerprint
        with self.assertRaises(ValueError):
            c.stage(self.db,doc)  # v1 must never silently discard the fingerprint
        doc['schema_version'] = 2
        for invalid in [None,True,{},'','a'*63,'0'*64]:
            with self.subTest(fingerprint=invalid),self.assertRaises(ValueError):
                c.stage(self.db,{**doc,'proposals':[{**item,'base_fingerprint':invalid}]})
        fresh = new_proposal('AGENT-NEW','https://example.org/new')['proposals'][0]
        doc['proposals'].insert(0,fresh)
        with self.assertRaisesRegex(ValueError,'base_fingerprint'):
            c.stage(self.db,doc)
        fresh['base_fingerprint'] = fingerprint
        self.assertEqual(c.check_proposal(self.db,doc)['proposals'][0]['issues'],['unexpected_base_fingerprint'])
        fresh['base_fingerprint'] = ''
        item['sources'][0]['checked_at'] = '2025-8-1'
        with self.assertRaisesRegex(ValueError,'checked_at'):
            c.stage(self.db,doc)
        self.assertEqual(c.proposals(self.db),[])
        item['sources'][0]['checked_at'] = '2025-08-01'
        request = json_request(doc)
        token = c.intake_preview(self.db,request)['preview_token']
        self.assertEqual(len(c.intake_stage(self.db,{**request,'preview_token':token})['proposal_ids']),2)

    def test_csv_snapshot_fingerprint_checks_content_and_token_checks_target(self):
        fingerprint = self.seed()
        input_row = csv_entry(title='Updated title')
        report = c.intake_preview(self.db,csv_request([input_row]))
        self.assertFalse(report['ready_to_stage'])
        self.assertIn('base_fingerprint',report['rows'][0]['issues'][0])
        request = csv_request([{**input_row,'base_fingerprint':fingerprint}])
        token = c.intake_preview(self.db,request)['preview_token']
        cloned_path = self.root/'clone.sqlite3'
        c.backup(self.db,cloned_path)
        clone = c.connect(cloned_path)
        self.addCleanup(clone.close)
        self.assertTrue(c.intake_preview(clone,request)['ready_to_stage'])
        with self.assertRaises(c.IntakeConflict):
            c.intake_stage(clone,{**request,'preview_token':token})
        other = c.connect(self.root/'different.sqlite3')
        self.addCleanup(other.close)
        c.import_csv(other,csv_bytes([row(title='Different research at the same version')]))
        report = c.intake_preview(other,request)
        self.assertEqual(report['rows'][0]['current_version'],1)
        self.assertFalse(report['ready_to_stage'])
        self.assertIn('passt nicht',report['rows'][0]['issues'][0])
        self.assertEqual(c.proposals(clone),[])
        self.assertEqual(c.proposals(other),[])

    def test_new_csv_keeps_deadline_provenance_and_never_infers_a_general_check(self):
        candidate = csv_entry('AGENT-NEW',0,employer='Synthetic employer',title='Synthetic role',
                              url='https://example.org/job',evidence='Synthetic posting evidence',
                              deadline_on='2025-09-15',deadline_source_url='https://example.org/job',
                              deadline_checked_on='2025-08-22',deadline_note='Original synthetic deadline')
        report = c.intake_preview(self.db,csv_request([candidate]))
        self.assertTrue(report['ready_to_stage'])
        self.assertNotIn('checked_on',report['rows'][0]['staged_patch'])
        self.assertNotIn('added_on',report['rows'][0]['staged_patch'])
        self.assertEqual(report['rows'][0]['sources'][0]['checked_at'],'2025-08-22')
        pid = c.intake_stage(
            self.db,{**csv_request([candidate]),'preview_token':report['preview_token']}
        )['proposal_ids'][0]
        self.assertEqual(c.jobs(self.db),[])
        c.resolve(self.db,pid,True)
        research = c.jobs(self.db)[0]['research']
        self.assertEqual(research['checked_on'],'')
        self.assertEqual(research['added_on'],'')
        self.assertEqual(research['deadline_checked_on'],'2025-08-22')
        self.assertEqual(research['deadline_on'],'2025-09-15')

    def test_own_downloads_are_recognized_without_echoing_or_importing_their_contents(self):
        self.seed()
        before = self.path.read_bytes()
        examples = [
            ('Rechercheauszug', json_request(c.export_research(self.db, ['SYN001']))),
            ('Eingabekopie', json_request({'schema_version':1, 'kind':'local_editor_copy',
                                         'fields':{'notes':'Private synthetic note'}})),
            ('Privater Stellenexport', json_request({'schema_version':1, 'exported_at':c.now(),
                                                   'jobs':c.jobs(self.db)})),
            ('Private Stellentabelle', {'format':'csv', 'text':c.export_csv(self.db).decode('utf-8')}),
        ]
        for label,request in examples:
            with self.subTest(label=label), self.assertRaisesRegex(ValueError, label) as rejected:
                c.intake_preview(self.db,request)
            self.assertNotIn('Private synthetic note', str(rejected.exception))
        self.assertEqual(self.path.read_bytes(), before)

    def test_json_preview_rejects_private_fields_and_duplicate_json_keys(self):
        self.seed()
        before = self.path.read_bytes()
        private = json_request(proposal(cover_letter_draft='Synthetic protected text'))
        with self.assertRaisesRegex(ValueError,'persönliche Felder'):
            c.intake_preview(self.db,private)
        duplicate = json_request(proposal())
        duplicate['text'] = duplicate['text'].replace('"base_version": 1','"base_version": 0, "base_version": 1')
        with self.assertRaisesRegex(ValueError,'doppelte Feldnamen'):
            c.intake_preview(self.db,duplicate)
        self.assertEqual(self.path.read_bytes(),before)

    def test_stage_rechecks_input_races_and_replays(self):
        fingerprint = self.seed()
        request = csv_request([csv_entry(base_fingerprint=fingerprint,title='First candidate')])
        token = c.intake_preview(self.db,request)['preview_token']
        changed = {**request,'text':request['text'].replace('First candidate','Changed input')}
        with self.assertRaises(c.IntakeConflict):
            c.intake_stage(self.db,{**changed,'preview_token':token})
        other = c.connect(self.path)
        self.addCleanup(other.close)
        approved_csv_import(other,csv_bytes([row(title='New research version')]))
        with self.assertRaises(c.IntakeConflict):
            c.intake_stage(self.db,{**request,'preview_token':token})
        self.assertEqual(c.proposals(self.db),[])

        json_input = json_request(proposal(version=2,title='Next candidate'))
        token = c.intake_preview(self.db,json_input)['preview_token']
        job = c.jobs(other)[0]
        c.save_personal(other,'SYN001',{**job['personal'],'notes':'Unrelated personal edit'},job['personal_version'])
        stage_request = {**json_input,'preview_token':token}
        pid = c.intake_stage(self.db,stage_request)['proposal_ids'][0]
        with self.assertRaises(c.IntakeConflict):
            c.intake_stage(self.db,stage_request)
        c.resolve(other,pid,False)
        with self.assertRaises(c.IntakeConflict):
            c.intake_stage(self.db,stage_request)
        self.assertEqual(len(c.proposals(self.db)),1)
        self.assertNotEqual(c.intake_preview(self.db,json_input)['preview_token'],token)

    def test_duplicate_preview_tracks_conditions_but_not_personal_edits(self):
        self.seed()
        request = json_request(new_proposal('AGENT-ONE','https://example.org/job'))
        first = c.intake_preview(self.db,request)
        self.assertEqual(first['rows'][0]['duplicate_versions'], {'SYN001':1})
        other = c.connect(self.path)
        self.addCleanup(other.close)
        current = c.jobs(other)[0]
        c.save_personal(other,'SYN001',dict(current['personal'],notes='Private note'),current['personal_version'])
        self.assertEqual(c.intake_preview(self.db,request)['preview_token'],first['preview_token'])
        c.correct_research(other,'SYN001',1,{'work_model':'Mobile after six months'},'New information')
        with self.assertRaises(c.IntakeConflict):
            c.intake_stage(self.db,{**request,'preview_token':first['preview_token']})
        latest = c.intake_preview(self.db,request)
        self.assertEqual(latest['rows'][0]['duplicate_versions'], {'SYN001':2})
        self.assertNotEqual(first['preview_token'],latest['preview_token'])
        self.assertEqual(c.proposals(self.db),[])
        self.assertEqual(c.jobs(self.db)[0]['personal']['notes'],'Private note')

    def test_duplicate_warnings_cover_accepted_pending_and_batch(self):
        self.seed()
        document = new_proposal('AGENT-ONE','https://example.org/job')
        document['proposals'] += new_proposal('AGENT-TWO','https://example.org/other')['proposals']
        request = json_request(document)
        first = c.intake_preview(self.db,request)
        self.assertTrue(first['ready_to_stage'])
        self.assertEqual(first['rows'][0]['duplicate_ids'],['SYN001'])
        self.assertIn('gleicher Anzeigenlink',first['rows'][0]['duplicate_reasons']['SYN001'])
        self.assertEqual(first['rows'][0]['batch_duplicate_ids'],['AGENT-TWO'])
        self.assertEqual(first['rows'][0]['batch_duplicate_reasons']['AGENT-TWO'],['gleicher Arbeitgeber und Titel'])
        self.assertEqual(first['rows'][0]['pending_duplicate_ids'],[])
        other = c.connect(self.path)
        self.addCleanup(other.close)
        c.stage(other,new_proposal('AGENT-OTHER','https://example.org/job'))
        with self.assertRaises(c.IntakeConflict):
            c.intake_stage(self.db,{**request,'preview_token':first['preview_token']})
        latest = c.intake_preview(self.db,request)
        self.assertTrue(latest['ready_to_stage'])
        self.assertEqual(latest['rows'][0]['pending_duplicate_ids'],['AGENT-OTHER'])
        self.assertIn('gleicher Anzeigenlink', latest['rows'][0]['pending_duplicate_reasons']['AGENT-OTHER'])
        c.intake_stage(self.db,{**request,'preview_token':latest['preview_token']})
        self.assertEqual([j['id'] for j in c.jobs(self.db)],['SYN001'])
        self.assertFalse(c.intake_preview(self.db,request)['ready_to_stage'])

    def test_legacy_json_checks_must_come_from_the_resulting_listing_and_preserve_history(self):
        self.seed()
        with self.assertRaisesRegex(ValueError,'checked_on'):
            c.stage(self.db,proposal(checked_on='0000-11-15'))
        with self.assertRaisesRegex(ValueError,'checked_on'):
            c.stage(self.db,proposal(checked_on='2026-11-16'))
        with self.assertRaisesRegex(ValueError,'checked_on'):
            c.stage(self.db,proposal(checked_on='2026-11-15',url='https://example.org/new'))
        with self.assertRaisesRegex(ValueError,'added_on'):
            c.stage(self.db,proposal(added_on='2025-07-21'))
        valid = proposal(checked_on='2026-11-15',evidence='Second independent source')
        preview = c.intake_preview(self.db,json_request(valid))
        self.assertTrue(preview['ready_to_stage'])
        pid = c.stage(self.db,valid)['proposal_ids'][0]
        with patch('cockpit.calendar_today',return_value=c.date(2020,1,1)):
            c.resolve(self.db,pid,True)
        research = c.jobs(self.db)[0]['research']
        self.assertEqual(research['checked_on'],'2026-11-15')
        self.assertIn('Earlier source evidence',research['evidence'])
        self.assertIn('2025-08-01',research['evidence'])
        self.assertIn('Second independent source',research['evidence'])

    def test_historical_pending_content_restores_and_can_be_rejected(self):
        self.seed()
        pid = c.stage(self.db,proposal())['proposal_ids'][0]
        # Reconstruct the fields older software accepted without checking their meaning.
        stale = {'checked_on':'2099-01-01','added_on':'2020-01-01','evidence':'Would overwrite evidence'}
        self.db.execute('UPDATE proposals SET patch=? WHERE id=?',(c.dump(stale),pid))
        self.db.commit()
        target = self.root/'old-copy.sqlite3'
        c.restore(self.path,target)
        restored = c.connect(target)
        self.addCleanup(restored.close)
        before = target.read_bytes()
        with self.assertRaises(ValueError):
            c.resolve(restored,pid,True)
        self.assertEqual(target.read_bytes(),before)
        self.assertEqual(c.resolve(restored,pid,False),{'state':'rejected'})
        self.assertEqual(c.jobs(restored)[0]['research']['evidence'],'Earlier source evidence')

    def test_legacy_pending_patch_cannot_apply_changes_outside_review(self):
        self.seed()
        document = proposal(title='Older proposal title')
        pid = c.stage(self.db,document)['proposal_ids'][0]
        staged = c.proposals(self.db)[0]
        self.assertIsNone(staged['review_block_reason'])
        self.assertIn('checked_on',staged['patch'])
        self.assertIn('evidence',staged['patch'])
        # The old release stored and showed the submitted patch without
        # deriving fields that preserve research provenance.
        old_patch = document['proposals'][0]['research']
        self.db.execute('UPDATE proposals SET patch=? WHERE id=?',(c.dump(old_patch),pid))
        self.db.commit()
        target = self.root/'legacy-review.sqlite3'
        c.restore(self.path,target)
        restored = c.connect(target)
        self.addCleanup(restored.close)
        before = target.read_bytes()
        record = c.proposals(restored)[0]
        self.assertEqual(record['patch'],old_patch)
        self.assertIn('verwerfen und neu vormerken',record['review_block_reason'])
        with self.assertRaisesRegex(ValueError,'verwerfen und neu vormerken'):
            c.resolve(restored,pid,True)
        self.assertEqual(target.read_bytes(),before)
        c.resolve(restored,pid,False)
        historical = c.proposals(restored)[0]
        self.assertEqual(historical['patch'],old_patch)
        self.assertIsNone(historical['review_block_reason'])
        restaged_id = c.stage(restored,document)['proposal_ids'][0]
        self.assertEqual(c.resolve(restored,restaged_id,True),{'state':'accepted'})
        approved = c.proposals(restored)[0]
        self.assertEqual(approved['patch'],staged['patch'])
        self.assertEqual(c.jobs(restored)[0]['research']['evidence'],approved['patch']['evidence'])

    def test_legacy_pending_source_and_rationale_validation_uses_staging_date(self):
        c.import_csv(self.db,csv_bytes([row()]))
        document = proposal()
        pid = c.stage(self.db,document)['proposal_ids'][0]
        source = document['proposals'][0]['sources'][0]
        variants = [
            (source,' \n','2026-11-18T08:00:00+00:00','Begründung'),
            ({**source,'note':' \n'},'Synthetic rationale','2026-11-18T08:00:00+00:00','Quellennotiz'),
            ({**source,'url':'https://example.org:port/example'},'Synthetic rationale','2026-11-18T08:00:00+00:00','Quelle'),
            (source,'Synthetic rationale','2026-11-14T08:00:00+00:00','Vormerkung'),
        ]
        for number,(item,rationale,created,issue) in enumerate(variants):
            with self.subTest(issue=issue):
                self.db.execute('UPDATE proposals SET sources=?,rationale=?,created_at=? WHERE id=?',
                                (c.dump([item]),rationale,created,pid))
                self.db.commit()
                target = self.root/f'legacy-source-{number}.sqlite3'
                c.restore(self.path,target)
                restored = c.connect(target)
                self.addCleanup(restored.close)
                record = c.proposals(restored)[0]
                self.assertIn(issue,record['review_block_reason'])
                before = target.read_bytes()
                with self.assertRaisesRegex(ValueError,issue):
                    c.resolve(restored,pid,True)
                self.assertEqual(target.read_bytes(),before)
                self.assertEqual(c.resolve(restored,pid,False),{'state':'rejected'})

    def test_safe_legacy_pending_with_unpadded_source_date_can_be_approved(self):
        c.import_csv(self.db,csv_bytes([row()]))
        document = proposal()
        document['proposals'][0]['sources'][0]['checked_at'] = '2025-8-2'
        pid = c.stage(self.db,document)['proposal_ids'][0]
        with patch('cockpit.calendar_today',return_value=c.date(2020,1,1)):
            self.assertIsNone(c.proposals(self.db)[0]['review_block_reason'])
            self.assertEqual(c.resolve(self.db,pid,True),{'state':'accepted'})
