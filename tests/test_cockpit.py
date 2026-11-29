import csv
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, redirect_stdout
import base64
import io
import json
import sqlite3
import tempfile
from threading import Barrier
import subprocess
import socket
import unittest
from unittest.mock import patch
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import cockpit as c

def csv_bytes(rows):
    buf=io.StringIO(newline=''); w=csv.DictWriter(buf,fieldnames=c.FIELDS);w.writeheader();w.writerows(rows)
    return buf.getvalue().encode('utf-8')

def row(rid='SYN001',**kwargs):
    return {**dict.fromkeys(c.FIELDS,''),'id':rid,'employer':'Synthetic Example','title':'Synthetic Coordinator','url':'https://example.org/job','notes':'Private synthetic note','priority':'Prüfen','application_status':'Gesammelt',**kwargs}

def proposal(rid='SYN001',version=1,**patch):
    return {'schema_version':1,'proposals':[{'id':rid,'base_version':version,'research':patch or {'title':'Updated synthetic title'},'sources':[{'url':'https://example.org/job','checked_at':'2026-11-15','note':'Synthetic source for test only'}],'rationale':'Test only, not a real job'}]}

def approved_csv_import(db, data, source_name='CSV'):
    # Existing tests deliberately exercise replacement, not default conflict handling.
    token = c.csv_import_preview(db, data)['preview_token']
    return c.import_csv(db, data, source_name, accept_preview=token)


class CatalogMetadataTests(unittest.TestCase):
    def test_locations_group_aliases_and_preserve_actual_alternatives(self):
        cases = {
            'Frankfurt am Main, Grand Tower': ['Frankfurt am Main'],
            'Frankfurt oder Hamburg': ['Frankfurt am Main', 'Hamburg'],
            'Arbeitsorte: Dinkelsbühl / Walsrode': ['Dinkelsbühl', 'Walsrode'],
            'Arbeitsorte: Berlin, Dinkelsbühl': ['Berlin', 'Dinkelsbühl'],
            'Berlin oder Homeoffice; DACH-Kunden': ['Berlin'],
            'Nach Vereinbarung': ['Unklar'],
            'Frankfurt/Oder oder Dinkelsbühl': ['Frankfurt (Oder)', 'Dinkelsbühl'],
            'Raum Frankfurt am Main/Wiesbaden oder 100 % remote; weitere Standorte': ['Frankfurt am Main', 'Wiesbaden'],
            'Deutschland remote; Arbeitgeber Berlin / Hamburg': ['Deutschland'],
            '100 % remote; Deutschland/München-Metadaten': ['Deutschland'],
            'Remote (Deutschland); optionale Büros in Berlin/Hamburg': ['Deutschland'],
            'Offenbach Kaiserlei/Hafen, ausdrücklich nicht Frankfurt': ['Offenbach am Main'],
            'Hessen; konkreter Arbeitsort nicht genannt': ['Hessen'],
            'Büro Frankfurt; konkreter Einsatzort offen': ['Unklar'],
            'Frankfurt / Leipzig; tatsächlicher Einsatzort offen': ['Unklar'],
            'Remote möglich; Teamtreffen in Baden-Württemberg': ['Unklar'],
        }
        for location, expected in cases.items():
            with self.subTest(location=location):
                self.assertEqual(c.catalog_metadata({'location': location, 'region': 'Legacy Region'})['location'], expected)

    def test_work_model_keeps_qualifications_and_negations(self):
        cases = {
            'Hybrid nach Einarbeitung': ['Hybrid'],
            'Hybrid; mehrere zusammenhängende Wochen vollständig remote möglich': ['Hybrid'],
            'Vollständig remote; gelegentliche Kundenbesuche vor Ort': ['Remote'],
            '100 % Remote oder vor Ort': ['Remote', 'Vor Ort'],
            'Remote möglich': ['Mobiles Arbeiten'],
            'Remote innerhalb Deutschlands möglich': ['Mobiles Arbeiten'],
            '100 % Homeoffice': ['Remote'],
            'Home-Office möglich': ['Mobiles Arbeiten'],
            '100 % remote nicht garantiert': ['Unklar'],
            'Hybrid? Noch offen.': ['Unklar'],
            'No hybrid or home office': ['Unklar'],
            'Präsenz; keine Remotezusage': ['Vor Ort'],
            '3 Tage Büro / 2 Tage remote': ['Hybrid'],
            'Drei Remote-Tage pro Woche': ['Hybrid'],
            'Zwei Tage/Woche Homeoffice': ['Hybrid'],
            'Bis 50 % der Wochenarbeitszeit mobil': ['Hybrid'],
            'Flexible und mobile Arbeitszeiten': ['Unklar'],
            'Mobiles Arbeiten möglich; Infrastruktur vor Ort': ['Mobiles Arbeiten'],
            'Flexible Arbeit; mobiles Arbeiten nicht ausdrücklich zugesagt': ['Unklar'],
            'Remote-friendly mit optionalen Onsite-Tagen, Quote offen': ['Mobiles Arbeiten'],
            'Vor Ort; keine Remote-Zusage': ['Vor Ort'],
            'Vor Ort; hybrides Arbeiten ist ausgeschlossen': ['Vor Ort'],
            'Remote-/Hybridmodell nicht genannt': ['Unklar'],
            'Kein Remote/Hybrid': ['Unklar'],
            'Büro beschrieben; Hybrid/Remote nicht ausdrücklich genannt': ['Unklar'],
            'Mobiles Arbeiten nur allgemeiner, rollenabhängiger Benefit': ['Unklar'],
            'Hybride Kundenprojekte; Arbeitgeber-FAQ nennt Remote': ['Unklar'],
            'Arbeitgeber-FAQ: 100 % Remote': ['Unklar'],
            'Erste zwölf Wochen zwingend vor Ort; anschließende Remote-Regel unbekannt': ['Unklar'],
            'Widerspruch: 100% remote, Benefits nennen Präsenz': ['Unklar'],
        }
        for work_model, expected in cases.items():
            with self.subTest(work_model=work_model):
                self.assertEqual(c.catalog_metadata({'work_model': work_model})['work_model'], expected)

    def test_source_precedence_for_work_model(self):
        for work_model, expected in [('', ['Hybrid']), ('Hybrid nicht bestätigt', ['Unklar']),
                                     ('100 % Homeoffice', ['Remote'])]:
            with self.subTest(work_model=work_model):
                self.assertEqual(c.catalog_metadata({'work_model': work_model,
                                                     'location': 'Berlin; hybrid'})['work_model'], expected)

    def test_job_type_schedule_and_duration_remain_independent(self):
        cases = (
            ('Trainee, Vollzeit, 18 Monate; unbefristet', '', ['Trainee'], ['Vollzeit'], ['Unbefristet']),
            ('Voll-/Teilzeit; Vertragsdauer offen', '', ['Unklar'], ['Vollzeit', 'Teilzeit'], ['Unklar']),
            ('Werkstudium / Praktikum', 'Teilzeit; Wochenstunden offen', ['Werkstudium', 'Praktikum'], ['Teilzeit'], ['Unklar']),
            ('Festanstellung; Laufzeit offen', '38 Stunden/Woche', ['Reguläre Stelle'], ['Unklar'], ['Unklar']),
            ('Pflichtpraktikum; keine reguläre Vollzeitstelle', '', ['Praktikum'], ['Unklar'], ['Unklar']),
            ('Freiberufliche Dozentur; keine Anstellung', '', ['Freie Mitarbeit'], ['Unklar'], ['Unklar']),
            ('Vollzeit; Teilzeit nur allgemeiner Benefit', '', ['Unklar'], ['Vollzeit'], ['Unklar']),
            ('Reguläre Anstellung; Vollzeit sekundär bestätigt', '', ['Reguläre Stelle'], ['Unklar'], ['Unklar']),
            ('Arbeitsumfang offen', 'Portal-Metadaten nennen Vollzeit', ['Unklar'], ['Unklar'], ['Unklar']),
            ('Graduate-Stelle; Vollzeit auf mehreren Jobportalen', '', ['Trainee'], ['Unklar'], ['Unklar']),
            ('Werkstudent; reguläre Teilzeit offen', '', ['Werkstudium'], ['Unklar'], ['Unklar']),
            ('Arbeitsumfang offen', '30 Urlaubstage bei Vollzeit', ['Unklar'], ['Unklar'], ['Unklar']),
            ('Interne Teilzeitrolle', '', ['Unklar'], ['Teilzeit'], ['Unklar']),
            ('', '10 h/Woche; befristet bis 2027', ['Unklar'], ['Unklar'], ['Befristet']),
            ('Werkstudent', 'Teilzeit möglich, befristet bis 2027', ['Werkstudium'], ['Teilzeit'], ['Befristet']),
            ('Festanstellung; unbefristet', 'Teilzeit; befristet bis 2027', ['Reguläre Stelle'], ['Teilzeit'], ['Unbefristet']),
            ('Trainee; Vertragsdauer nicht bestätigt', 'Teilzeit; befristet bis 2027', ['Trainee'], ['Teilzeit'], ['Unklar']),
            ('Trainee; unbefristet nur laut Stepstone', 'Teilzeit; befristet bis 2027', ['Trainee'], ['Teilzeit'], ['Unklar']),
            ('Trainee; Vertragsdauer widersprüchlich', '10 h/Woche; unbefristet', ['Trainee'], ['Unklar'], ['Unklar']),
            ('Trainee; widersprüchliche Vertragsdauer: befristet oder unbefristet', '10 h/Woche; unbefristet', ['Trainee'], ['Unklar'], ['Unklar']),
            ('', 'Teilzeit nicht zugesagt; unbefristeter Arbeitsvertrag', ['Unklar'], ['Unklar'], ['Unbefristet']),
            ('', '10 h/Woche; laut Stepstone befristet', ['Unklar'], ['Unklar'], ['Unklar']),
            ('', 'Befristete Arbeitszeitreduzierung auf 10 h/Woche', ['Unklar'], ['Unklar'], ['Unklar']),
        )
        for employment, hours, expected_type, expected_schedule, expected_contract in cases:
            with self.subTest(employment=employment, hours=hours):
                research = {'employment': employment, 'hours': hours}
                derived = c.catalog_metadata(research)
                self.assertEqual((derived['employment'], derived['schedule'], derived['contract']),
                                 (expected_type, expected_schedule, expected_contract))
                self.assertEqual(research, {'employment': employment, 'hours': hours})


class CockpitTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.path=Path(self.tmp.name)/'main.sqlite3';self.db=c.connect(self.path);c.init(self.db)
    def tearDown(self):
        self.db.close();self.tmp.cleanup()
    def test_agent_export_check_stage_and_intervening_change_cli_workflow(self):
        self.seed();job=c.jobs(self.db)[0]
        c.save_personal(self.db,job['id'],{**job['personal'],'notes':'SYNTHETIC-PRIVATE-NOTE'},
                        job['personal_version'],'SYNTHETIC-PRIVATE-DRAFT',True)
        c.save_snippet(self.db,{'id':None,'version':0,'title':'Synthetic private snippet','body':'SYNTHETIC-PRIVATE-SNIPPET'})
        personal=[tuple(r) for r in self.db.execute('SELECT * FROM personal')]
        snippets=[tuple(r) for r in self.db.execute('SELECT * FROM snippets')]
        root=Path(self.tmp.name);export=root/'research-context.json';incoming=root/'agent-proposal.json'
        def cli(*args):
            return subprocess.run([sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(self.path),*args],
                                  capture_output=True,timeout=5)
        before=self.path.read_bytes();result=cli('export-research',str(export))
        self.assertEqual(result.returncode,0,result.stderr);self.assertEqual(self.path.read_bytes(),before)
        self.assertNotIn(b'SYNTHETIC-PRIVATE',export.read_bytes())
        context=json.loads(export.read_bytes())['jobs'][0]
        document=proposal(context['id'],context['research_version'],title='Synthetic agent proposal title')
        incoming.write_text(json.dumps(document))
        result=cli('check-proposal',str(incoming));self.assertEqual(result.returncode,0,result.stderr)
        self.assertTrue(json.loads(result.stdout)['ready_to_stage']);self.assertEqual(self.path.read_bytes(),before)
        result=cli('stage',str(incoming));self.assertEqual(result.returncode,0,result.stderr)
        pid=json.loads(result.stdout)['proposal_ids'][0]
        self.assertEqual(c.jobs(self.db)[0]['research']['title'],'Synthetic Coordinator')
        self.assertEqual(c.proposals(self.db)[0]['state'],'pending')
        self.assertEqual([tuple(r) for r in self.db.execute('SELECT * FROM personal')],personal)
        self.assertEqual([tuple(r) for r in self.db.execute('SELECT * FROM snippets')],snippets)
        blocked=cli('check-proposal',str(incoming));self.assertEqual(blocked.returncode,2)
        self.assertIn('pending_proposal_exists',json.loads(blocked.stdout)['proposals'][0]['issues'])
        # Only synthetic fixture cleanup, not an agent's authority to reject real proposals.
        c.resolve(self.db,pid,False)
        ready=cli('check-proposal',str(incoming));self.assertEqual(ready.returncode,0)
        approved_csv_import(self.db,csv_bytes([row(title='Synthetic newer research')]))
        before_failed_stage=self.path.read_bytes()
        stale=cli('stage',str(incoming));self.assertNotEqual(stale.returncode,0)
        self.assertEqual(stale.stdout,b'');self.assertIn(b'Veraltete Basis',stale.stderr)
        self.assertEqual(self.path.read_bytes(),before_failed_stage)
        self.assertEqual(c.jobs(self.db)[0]['research']['title'],'Synthetic newer research')
        self.assertFalse(any(p['state']=='pending' for p in c.proposals(self.db)))
        self.assertEqual([tuple(r) for r in self.db.execute('SELECT * FROM personal')],personal)
        self.assertEqual([tuple(r) for r in self.db.execute('SELECT * FROM snippets')],snippets)

    def preflight_cli(self,document,source=None):
        proposal_path=Path(self.tmp.name)/'preflight-input.json'
        proposal_path.write_text(json.dumps(document))
        return subprocess.run([sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(source or self.path),
                               'check-proposal',str(proposal_path)],capture_output=True,timeout=5)

    def test_proposal_preflight_is_readonly_for_schema1_and_schema2(self):
        self.seed();job=c.jobs(self.db)[0]
        c.save_personal(self.db,job['id'],{**job['personal'],'notes':'SYNTHETIC-DO-NOT-EXPORT-NOTE'},
                        job['personal_version'],'SYNTHETIC-DO-NOT-EXPORT-DRAFT',True)
        for schema in (2,1):
            if schema==1:
                self.db.execute('DROP TABLE snippets');self.db.execute('PRAGMA user_version=1');self.db.commit()
            before=self.path.read_bytes();result=self.preflight_cli(proposal())
            self.assertEqual(result.returncode,0,result.stderr)
            report=json.loads(result.stdout)
            self.assertTrue(report['read_only']);self.assertTrue(report['ready_to_stage'])
            self.assertTrue(report['snapshot_only']);self.assertFalse(report['sources_verified'])
            self.assertEqual(report['proposals'],[{'id':'SYN001','base_version':1,'current_version':1,
                                                  'issues':[],'duplicate_ids':[],'batch_duplicate_ids':[]}])
            self.assertNotIn(b'SYNTHETIC-DO-NOT-EXPORT',result.stdout)
            self.assertEqual(self.path.read_bytes(),before)
            self.assertEqual(self.db.execute('PRAGMA user_version').fetchone()[0],schema)
        self.assertFalse((self.path.parent/'backups').exists())

    def test_proposal_preflight_reports_pending_and_stale_without_staging(self):
        self.seed();c.stage(self.db,proposal());before=self.path.read_bytes()
        for version in (1,2):
            result=self.preflight_cli(proposal(version=version))
            self.assertEqual(result.returncode,2,result.stderr)
            report=json.loads(result.stdout);self.assertFalse(report['ready_to_stage'])
            issues=report['proposals'][0]['issues'];self.assertIn('pending_proposal_exists',issues)
            self.assertEqual('stale_base_version' in issues,version==2)
            self.assertEqual(self.path.read_bytes(),before)

    def test_new_proposal_preflight_warns_duplicates_but_never_accepts(self):
        self.seed();before=self.path.read_bytes()
        result=self.preflight_cli(proposal('AGENT-NEW',0,employer='Synthetic Example',
            title='Synthetic Coordinator',url='https://example.org/job',evidence='Synthetic only'))
        self.assertEqual(result.returncode,0,result.stderr);report=json.loads(result.stdout)
        self.assertTrue(report['ready_to_stage'])
        self.assertEqual(report['proposals'][0]['duplicate_ids'],['SYN001'])
        self.assertEqual(self.path.read_bytes(),before)
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM proposals').fetchone()[0],0)
        # Same-file candidates are warned separately; none is inserted into jobs.
        fields={'employer':'Other Synthetic','title':'Same New Role','url':'https://example.org/new','evidence':'Synthetic only'}
        batch=proposal('NEW-ONE',0,**fields)
        batch['proposals']+=proposal('NEW-TWO',0,**fields)['proposals']
        result=self.preflight_cli(batch);self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual([p['duplicate_ids'] for p in json.loads(result.stdout)['proposals']],[[],[]])
        self.assertEqual([p['batch_duplicate_ids'] for p in json.loads(result.stdout)['proposals']], [['NEW-TWO'],['NEW-ONE']])
        self.assertEqual(self.path.read_bytes(),before)

    def test_preflight_batch_warnings_share_matching_rules_without_changing_readiness(self):
        self.seed();before=self.path.read_bytes();entries=[]
        for rid,employer,title,url in (
            ('BATCH-A','Batch Firm','Batch Role','https://example.org/batch'),
            ('BATCH-B','Different Firm','Different Role','http://EXAMPLE.ORG/batch/'),
            ('BATCH-C',' batch   firm ','BATCH ROLE','https://example.org/other'),
            ('BATCH-D','Fourth Firm','Fourth Role','https://example.org/Batch')):
            entries+=proposal(rid,0,employer=employer,title=title,url=url,evidence='Synthetic only')['proposals']
        result=self.preflight_cli({'schema_version':1,'proposals':entries})
        self.assertEqual(result.returncode,0,result.stderr);report=json.loads(result.stdout)
        self.assertTrue(report['ready_to_stage'])
        self.assertEqual([p['batch_duplicate_ids'] for p in report['proposals']],
                         [['BATCH-B','BATCH-C'],['BATCH-A'],['BATCH-A'],[]])
        self.assertTrue(all(not p['duplicate_ids'] for p in report['proposals']))
        self.assertEqual(self.path.read_bytes(),before)

    def test_preflight_invalid_inputs_or_missing_source_never_create_database(self):
        self.seed();before=self.path.read_bytes();root=Path(self.tmp.name)
        missing=root/'missing-directory'/'absent.sqlite3'
        for document in (proposal(),proposal(notes='Forbidden personal data'),{'schema_version':1,'proposals':[]}):
            result=self.preflight_cli(document,missing)
            self.assertNotEqual(result.returncode,0);self.assertEqual(result.stdout,b'')
            self.assertFalse(missing.parent.exists())
        for raw in (b'{broken',b' '*(c.MAX_BYTES+1)):
            proposal_path=root/'malformed-proposal.json';proposal_path.write_bytes(raw)
            result=subprocess.run([sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(self.path),
                'check-proposal',str(proposal_path)],capture_output=True,timeout=5)
            self.assertNotEqual(result.returncode,0);self.assertEqual(result.stdout,b'')
            self.assertEqual(self.path.read_bytes(),before)

    def export_cli(self,command,target):
        # CLI changes umask intentionally; restore it after this in-process test.
        previous=c.os.umask(0o077)
        try:
            with patch('sys.argv',['cockpit.py','--db',str(self.path),command,str(target)]),redirect_stdout(io.StringIO()):
                c.main()
        finally:c.os.umask(previous)

    def test_export_render_failure_does_not_leave_final_file(self):
        self.seed();before=self.path.read_bytes()
        for command,renderer in (('export-csv','export_csv'),('export-research','dump')):
            target=Path(self.tmp.name)/(command+'.out')
            with patch('cockpit.'+renderer,side_effect=ValueError('Synthetic render failure')):
                with self.assertRaises(ValueError):self.export_cli(command,target)
            self.assertFalse(target.exists())
        self.assertEqual(self.path.read_bytes(),before)

    def test_partial_export_write_is_cleaned_and_retry_keeps_exact_format(self):
        self.seed();before=self.path.read_bytes();factory=c.tempfile.NamedTemporaryFile
        @contextmanager
        def interrupted_file(*args,**kwargs):
            with factory(*args,**kwargs) as output:
                class BrokenOutput:
                    name=output.name
                    def write(self,data):
                        output.write(data[:3]);output.flush()
                        raise OSError('Synthetic disk full')
                yield BrokenOutput()
        for command in ('export-csv','export-research'):
            target=Path(self.tmp.name)/(command+'.out')
            with patch('cockpit.tempfile.NamedTemporaryFile',interrupted_file):
                with self.assertRaises(OSError):self.export_cli(command,target)
            self.assertFalse(target.exists());self.assertFalse(list(target.parent.glob('.export-*')))
            self.export_cli(command,target)
            self.assertEqual(target.stat().st_mode & 0o777,0o600)
            if command=='export-csv':self.assertEqual(target.read_bytes(),c.export_csv(self.db))
            else:self.assertEqual(json.loads(target.read_bytes())['jobs'],c.export_research(self.db)['jobs'])
        self.assertEqual(self.path.read_bytes(),before)

    def test_export_publication_refuses_competing_target_and_unsupported_links(self):
        self.seed();before=self.path.read_bytes();link=c.os.link;marker=b'Synthetic competing file'
        for command in ('export-csv','export-research'):
            target=Path(self.tmp.name)/(command+'.out')
            def racing_link(source,destination):
                Path(destination).write_bytes(marker)
                return link(source,destination)
            with patch('cockpit.os.link',side_effect=racing_link):
                with self.assertRaises(FileExistsError):self.export_cli(command,target)
            self.assertEqual(target.read_bytes(),marker)
            unsupported=target.with_suffix('.unsupported')
            with patch('cockpit.os.link',side_effect=OSError('Synthetic unsupported link')):
                with self.assertRaises(OSError):self.export_cli(command,unsupported)
            self.assertFalse(unsupported.exists());self.assertFalse(list(target.parent.glob('.export-*')))
        self.assertEqual(self.path.read_bytes(),before)

    def test_personal_cli_exports_are_readonly_for_both_schemas(self):
        self.seed();j=c.jobs(self.db)[0];c.save_personal(self.db,j['id'],j['personal'],j['personal_version'],'Synthetic preserved draft',True)
        for schema in (2,1):
            if schema==1:
                self.db.execute('DROP TABLE snippets');self.db.execute('PRAGMA user_version=1');self.db.commit()
            before=self.path.read_bytes();csv_target=Path(self.tmp.name)/f'export-{schema}.csv'
            command=[sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(self.path)]
            doc=json.loads(subprocess.run(command+['export-json'],check=True,capture_output=True).stdout)
            self.assertEqual(doc['jobs'][0]['cover_letter_draft'],'Synthetic preserved draft')
            self.assertEqual(doc['jobs'][0]['personal']['notes'],'Private synthetic note')
            self.assertTrue(doc['jobs'][0]['favorite'])
            subprocess.run(command+['export-csv',str(csv_target)],check=True,capture_output=True)
            self.assertEqual(c.parse_csv(csv_target.read_bytes())[0]['notes'],'Private synthetic note')
            self.assertEqual(csv_target.stat().st_mode & 0o777,0o600)
            self.assertNotEqual(subprocess.run(command+['export-csv',str(csv_target)],capture_output=True).returncode,0)
            self.assertEqual(self.path.read_bytes(),before)
            self.assertEqual(self.db.execute('PRAGMA user_version').fetchone()[0],schema)
        self.assertFalse((self.path.parent/'backups').exists())

    def test_personal_cli_exports_reject_missing_invalid_and_source_targets(self):
        self.seed();root=Path(self.tmp.name);before=self.path.read_bytes()
        missing=root/'absent-directory'/'absent.sqlite3';invalid=root/'invalid.sqlite3';invalid.write_bytes(b'Synthetic invalid database')
        alias=root/'source-alias.csv';alias.symlink_to(self.path)
        for command in ('export-json','export-csv'):
            for source in (missing,invalid):
                target=root/(command+'-not-created.csv')
                result=subprocess.run([sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(source),command]+([str(target)] if command=='export-csv' else []),capture_output=True)
                self.assertNotEqual(result.returncode,0);self.assertEqual(result.stdout,b'')
                self.assertFalse(target.exists());self.assertFalse(missing.parent.exists())
        for target in (self.path,alias):
            result=subprocess.run([sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(self.path),'export-csv',str(target)],capture_output=True)
            self.assertNotEqual(result.returncode,0)
        self.assertEqual(self.path.read_bytes(),before);self.assertEqual(invalid.read_bytes(),b'Synthetic invalid database')

    def test_invalid_import_preflight_does_not_open_database(self):
        old=self.make_v1();old.close();source=Path(self.tmp.name)/'old.sqlite3';before=source.read_bytes()
        missing=Path(self.tmp.name)/'not-created'/'new.sqlite3';root=Path(self.tmp.name)
        cases=[]
        for command in ('stage','import-csv'):
            cases.append((command,root/'absent-input'))
            invalid=root/(command+'-invalid');invalid.write_bytes(b'{broken')
            cases.append((command,invalid))
            large=root/(command+'-large');large.write_bytes(b' '*(c.MAX_BYTES+1))
            cases.append((command,large))
        invalid_fields=root/'invalid-fields.json';bad=proposal();bad['proposals'][0]['research']={'notes':'Synthetic forbidden field'};invalid_fields.write_text(json.dumps(bad));cases.append(('stage',invalid_fields))
        for command,input_path in cases:
            for target in (source,missing):
                with self.subTest(command=command,input=input_path.name,target=target.name):
                    result=subprocess.run([sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(target),command,str(input_path)],capture_output=True,timeout=5)
                    self.assertNotEqual(result.returncode,0)
                    self.assertEqual(source.read_bytes(),before)
                    self.assertFalse(missing.parent.exists())
                    self.assertFalse((source.parent/'backups').exists())

    def test_valid_cli_imports_still_create_and_stage_after_preflight(self):
        root=Path(self.tmp.name);csv_path=root/'synthetic.csv';csv_path.write_bytes(csv_bytes([row()]))
        created=root/'new-cli.sqlite3'
        result=subprocess.run([sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(created),'import-csv',str(csv_path)],capture_output=True,check=True)
        self.assertEqual(json.loads(result.stdout)['added'],1)
        checked=c.validate_backup(created)
        try:self.assertEqual(checked.execute('SELECT COUNT(*) FROM jobs').fetchone()[0],1)
        finally:checked.close()
        old=self.make_v1();personal=[tuple(r) for r in old.execute('SELECT * FROM personal')];old.close()
        doc_path=root/'synthetic.json';doc_path.write_text(json.dumps(proposal()))
        source=root/'old.sqlite3'
        result=subprocess.run([sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(source),'stage',str(doc_path)],capture_output=True,check=True)
        self.assertEqual(len(json.loads(result.stdout)['proposal_ids']),1)
        checked=c.validate_backup(source)
        try:
            self.assertEqual(checked.execute('PRAGMA user_version').fetchone()[0],2)
            self.assertEqual(checked.execute("SELECT COUNT(*) FROM proposals WHERE state='pending'").fetchone()[0],1)
            self.assertEqual([tuple(r) for r in checked.execute('SELECT * FROM personal')],personal)
        finally:checked.close()
        self.assertEqual(len(list((root/'backups').glob('before-schema2-*'))),1)

    def test_failed_server_port_does_not_create_or_migrate_database(self):
        old=self.make_v1();old.close();source=Path(self.tmp.name)/'old.sqlite3';before=source.read_bytes()
        missing=Path(self.tmp.name)/'missing-directory'/'new.sqlite3'
        with socket.socket() as occupied:
            occupied.bind(('127.0.0.1',0));occupied.listen();port=occupied.getsockname()[1]
            for path in (source,missing):
                for bad_port in (1,65536,port):
                    with self.subTest(path=path.name,port=bad_port):
                        result=subprocess.run([sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(path),'serve','--port',str(bad_port)],capture_output=True,timeout=5)
                        self.assertNotEqual(result.returncode,0)
                        self.assertEqual(source.read_bytes(),before)
                        self.assertFalse(missing.parent.exists())
        self.assertFalse((source.parent/'backups').exists())

    def test_server_closes_bound_socket_and_database_after_startup_failure(self):
        with patch('cockpit.HTTPServer') as factory,patch('cockpit.connect',side_effect=OSError('Synthetic open failure')):
            with self.assertRaises(OSError):c.serve_local('synthetic.sqlite3',8765)
            factory.return_value.server_close.assert_called_once()
        with patch('cockpit.HTTPServer') as factory,patch('cockpit.connect') as connector,patch('cockpit.init',side_effect=ValueError('Synthetic migration failure')):
            with self.assertRaises(ValueError):c.serve_local('synthetic.sqlite3',8765)
            connector.return_value.close.assert_called_once()
            factory.return_value.server_close.assert_called_once()
            factory.return_value.serve_forever.assert_not_called()
    def test_research_export_is_readonly_minimal_and_no_overwrite(self):
        c.import_csv(self.db,csv_bytes([row(fit='EXCLUDED-FIT',match_url='https://example.org/EXCLUDED-MATCH',metadata_url='https://example.org/EXCLUDED-META',sources_url='https://example.org/EXCLUDED-SOURCES',notes='EXCLUDED-NOTES',checked_on='2026-11-12',evidence='Synthetic source uncertainty')]))
        j=c.jobs(self.db)[0]
        c.save_personal(self.db,j['id'],j['personal'],j['personal_version'],'EXCLUDED-DRAFT',True)
        c.save_snippet(self.db,{'id':None,'title':'EXCLUDED-SNIPPET','body':'EXCLUDED-BODY','version':0})
        for schema in (2,1):
            if schema==1:
                self.db.execute('DROP TABLE snippets');self.db.execute('PRAGMA user_version=1');self.db.commit()
            before=self.path.read_bytes();target=Path(self.tmp.name)/('research-'+str(schema)+'.json')
            command=[sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(self.path),'export-research',str(target)]
            subprocess.run(command,check=True,capture_output=True)
            raw=target.read_text();doc=json.loads(raw)
            self.assertNotIn('EXCLUDED-',raw)
            self.assertEqual(doc['kind'],'research_snapshot')
            item=doc['jobs'][0]
            self.assertEqual(set(item),{'id','research_version','research','base_fingerprint'})
            self.assertRegex(item['base_fingerprint'],r'^[a-f0-9]{64}$')
            self.assertEqual(item['research_version'],1)
            self.assertEqual(item['research']['checked_on'],'2026-11-12')
            self.assertEqual(item['research']['evidence'],'Synthetic source uncertainty')
            self.assertEqual(target.stat().st_mode & 0o777,0o600)
            self.assertNotEqual(subprocess.run(command,capture_output=True).returncode,0)
            self.assertEqual(target.read_text(),raw)
            self.assertEqual(self.path.read_bytes(),before)
            self.assertEqual(self.db.execute('PRAGMA user_version').fetchone()[0],schema)
        self.assertFalse(list((self.path.parent/'backups').glob('before-schema2-*')))

    def test_inspect_database_is_readonly_content_free_for_schema1_and_2(self):
        c.import_csv(self.db,csv_bytes([row(title='PRIVATE-SYNTHETIC-TITLE',notes='PRIVATE-SYNTHETIC-NOTE')]))
        c.save_snippet(self.db,{'id':None,'version':0,'title':'PRIVATE-SYNTHETIC-SNIPPET','body':'PRIVATE-SYNTHETIC-BODY'})
        for schema in (2,1):
            if schema==1:
                self.db.execute('DROP TABLE snippets');self.db.execute('PRAGMA user_version=1');self.db.commit()
            before=self.path.read_bytes()
            result=subprocess.run([sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(self.path),'inspect-db'],capture_output=True,timeout=5)
            self.assertEqual(result.returncode,0,result.stderr)
            report=json.loads(result.stdout)
            self.assertEqual(report['schema_version'],schema);self.assertTrue(report['read_only'])
            self.assertEqual(report['migration_required_for_editing'],schema==1)
            self.assertEqual(report['counts']['jobs'],1);self.assertEqual(report['counts']['personal'],1)
            self.assertEqual(set(report['counts']),set(c.SCHEMA if schema==2 else c.SCHEMA_V1))
            self.assertNotIn(b'PRIVATE-SYNTHETIC',result.stdout);self.assertNotIn(b'SYN001',result.stdout)
            self.assertEqual(self.path.read_bytes(),before)
        self.assertFalse((self.path.parent/'backups').exists())

    def test_inspect_database_rejects_missing_or_invalid_file_without_creation(self):
        root=Path(self.tmp.name);missing=root/'absent'/'missing.sqlite3'
        invalid=root/'invalid.sqlite3';invalid.write_bytes(b'PRIVATE-SYNTHETIC-NOT-A-DB')
        for path in (missing,invalid):
            result=subprocess.run([sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(path),'inspect-db'],capture_output=True,timeout=5)
            self.assertNotEqual(result.returncode,0);self.assertEqual(result.stdout,b'')
            self.assertNotIn(b'PRIVATE-SYNTHETIC',result.stderr)
        self.assertFalse(missing.parent.exists());self.assertEqual(invalid.read_bytes(),b'PRIVATE-SYNTHETIC-NOT-A-DB')

    def test_cli_requires_explicit_database_before_reading_or_changing_default(self):
        self.seed();root=Path(self.tmp.name)/'source';root.mkdir()
        program=root/'cockpit.py';program.write_bytes((c.ROOT/'cockpit.py').read_bytes())
        (root/'job_fields.py').write_bytes((c.ROOT/'job_fields.py').read_bytes())
        data=root/'data';data.mkdir();default=data/'cockpit.sqlite3';c.backup(self.db,default)
        db=sqlite3.connect(default);db.execute('DROP TABLE snippets');db.execute('PRAGMA user_version=1');db.commit();db.close()
        original=default.read_bytes()
        commands=[['inspect-db'],['export-json'],['serve','--port','0'],['backup','new.sqlite3'],['restore','input.sqlite3'],
                  ['export-csv','out.csv'],['export-research','out.json'],['check-proposal','input.json'],
                  ['stage','input.json'],['import-csv','input.csv'],['preview-viewer-favorites','stars.json'],
                  ['copy-viewer-favorites','stars.json','new.sqlite3']]
        for args in commands:
            result=subprocess.run([sys.executable,'-B',str(program),*args],cwd=root,capture_output=True,timeout=5)
            self.assertEqual(result.returncode,2,result.stderr)
            self.assertIn(b'--db',result.stderr);self.assertEqual(result.stdout,b'')
            self.assertEqual(default.read_bytes(),original)
        self.assertEqual(sorted(str(p.relative_to(root)) for p in root.rglob('*') if p.is_file()),
                         ['cockpit.py','data/cockpit.sqlite3','job_fields.py'])
        result=subprocess.run([sys.executable,'-B',str(program),'--help'],cwd=root,capture_output=True,timeout=5)
        self.assertEqual(result.returncode,0);self.assertIn(b'--db',result.stdout)

    def test_cli_omitted_database_does_not_create_fallback_directory(self):
        root=Path(self.tmp.name)/'empty-source';root.mkdir();program=root/'cockpit.py'
        program.write_bytes((c.ROOT/'cockpit.py').read_bytes())
        (root/'job_fields.py').write_bytes((c.ROOT/'job_fields.py').read_bytes())
        result=subprocess.run([sys.executable,'-B',str(program),'export-json'],cwd=root,capture_output=True,timeout=5)
        self.assertEqual(result.returncode,2);self.assertEqual(result.stdout,b'')
        self.assertFalse((root/'data').exists())

    def test_manual_correction_keeps_identity_personal_history_and_invalidates_stale_proposal(self):
        c.import_csv(self.db,csv_bytes([row(checked_on='2026-11-12',evidence='Synthetic prior evidence',availability='Closed per prior source')]))
        job=c.jobs(self.db)[0];c.save_personal(self.db,job['id'],job['personal'],1,'Synthetic protected draft',True)
        c.save_snippet(self.db,{'id':None,'version':0,'title':'Synthetic','body':'Protected snippet'})
        pid=c.stage(self.db,proposal(title='Pending old title'))['proposal_ids'][0]
        personal=[tuple(r) for r in self.db.execute('SELECT * FROM personal')]
        snippets=[tuple(r) for r in self.db.execute('SELECT * FROM snippets')]
        proposals=[tuple(r) for r in self.db.execute('SELECT * FROM proposals')]
        result=c.correct_research(self.db,'SYN001',1,{'title':'Corrected synthetic title'},'Typo correction')
        self.assertEqual(result,{'id':'SYN001','version':2,'changed':True})
        after=c.jobs(self.db)[0];self.assertEqual(len(c.jobs(self.db)),1)
        self.assertEqual(after['research']['title'],'Corrected synthetic title')
        self.assertEqual(after['research']['checked_on'],'')
        self.assertEqual(after['research']['availability'],'Closed per prior source')
        for text in ('Manuelle Korrektur','Synthetic prior evidence','2026-11-12','Typo correction'):
            self.assertIn(text,after['research']['evidence'])
        self.assertEqual([tuple(r) for r in self.db.execute('SELECT * FROM personal')],personal)
        self.assertEqual([tuple(r) for r in self.db.execute('SELECT * FROM snippets')],snippets)
        self.assertEqual([tuple(r) for r in self.db.execute('SELECT * FROM proposals')],proposals)
        with self.assertRaises(ValueError):c.resolve(self.db,pid,True)
        audit=json.loads(self.db.execute("SELECT detail FROM audit WHERE action='manual_research_correction'").fetchone()[0])
        self.assertEqual(audit['before'],{'title':'Synthetic Coordinator'})
        self.assertEqual(audit['after'],{'title':'Corrected synthetic title'})

    def test_manual_correction_rejects_conflicts_and_requires_exact_duplicate_confirmation(self):
        c.import_csv(self.db,csv_bytes([row(),row('SYN002',employer='Other',title='Other',url='https://example.org/other')]))
        before=self.path.read_bytes()
        with self.assertRaises(ValueError):c.correct_research(self.db,'SYN001',9,{'title':'Wrong'},'Reason')
        self.assertEqual(self.path.read_bytes(),before)
        with self.assertRaises(c.DuplicateWarning):c.correct_research(self.db,'SYN001',1,{'url':'https://example.org/other'},'Reason')
        self.assertEqual(self.path.read_bytes(),before)
        other=c.jobs(self.db)[1]
        c.correct_research(self.db,'SYN001',1,{'url':'https://example.org/other'},'Intentional separate listing',['SYN002'])
        self.assertEqual(len(c.jobs(self.db)),2);self.assertEqual(c.jobs(self.db)[1],other)
        corrected=self.path.read_bytes()
        with self.assertRaises(ValueError):c.correct_research(self.db,'SYN001',1,{'title':'Stale'},'Reason')
        self.assertEqual(self.path.read_bytes(),corrected)

    def test_correction_location_employment_keeps_personal_and_audit(self):
        self.seed()
        personal=[tuple(r) for r in self.db.execute('SELECT * FROM personal')]
        result=c.correct_research(self.db,'SYN001',1,{'location':' Synthetic Stadt ','employment':' Teilzeit / befristet '},'Synthetic details')
        after=c.jobs(self.db)[0]
        self.assertEqual(result['version'],2)
        self.assertEqual(after['research']['location'],'Synthetic Stadt')
        self.assertEqual(after['research']['employment'],'Teilzeit / befristet')
        self.assertEqual([tuple(r) for r in self.db.execute('SELECT * FROM personal')],personal)
        audit=json.loads(self.db.execute("SELECT detail FROM audit WHERE action='manual_research_correction' ORDER BY id DESC").fetchone()[0])
        self.assertEqual(audit['after'],{'location':'Synthetic Stadt','employment':'Teilzeit / befristet'})
        self.assertIn('location',audit['before']);self.assertIn('employment',audit['before'])
        self.assertEqual(after['research']['checked_on'],'')
        c.correct_research(self.db,'SYN001',2,{'location':'','employment':''},'Clear optional details')
        self.assertEqual(c.jobs(self.db)[0]['research']['location'],'')
        self.assertEqual(c.jobs(self.db)[0]['research']['employment'],'')
        before=self.path.read_bytes()
        for patch in ({'location':None},{'employment':'x'*50001},{'notes':'bad'}):
            with self.assertRaises(ValueError):c.correct_research(self.db,'SYN001',3,patch,'Invalid')
            self.assertEqual(self.path.read_bytes(),before)

    def test_manual_research_review_and_deadline_preserve_personal_and_provenance(self):
        c.import_csv(self.db,csv_bytes([row(evidence='Prior synthetic evidence')]))
        pid=c.stage(self.db,proposal(title='Old pending title'))['proposal_ids'][0]
        personal=[tuple(r) for r in self.db.execute('SELECT * FROM personal')]
        deadline={'deadline_on':'2026-12-01','deadline_source_url':'https://example.org/deadline',
                  'deadline_checked_on':'2026-11-01','deadline_note':'Employer says apply by this date'}
        review={'url':'https://example.org/current','checked_on':'2026-11-01'}
        result=c.correct_research(self.db,'SYN001',1,dict(deadline,hours='30 hours',work_model='Hybrid',
                                 salary='Published range',availability='Open according to source'),
                                 'Checked conditions and deadline only',review=review)
        self.assertEqual(result['version'],2)
        research=c.jobs(self.db)[0]['research']
        self.assertEqual(research['checked_on'],'2026-11-01')
        self.assertIn('https://example.org/current',research['evidence'])
        self.assertIn('Checked conditions and deadline only',research['evidence'])
        self.assertIn('Frühere Belegnotizen',research['evidence'])
        self.assertEqual({k:research[k] for k in c.DEADLINE},deadline)
        with self.assertRaises(ValueError):c.resolve(self.db,pid,True)
        c.correct_research(self.db,'SYN001',2,{},'Rechecked, conditions unchanged',review=review)
        self.assertIn('Rechecked, conditions unchanged',c.jobs(self.db)[0]['research']['evidence'])
        c.correct_research(self.db,'SYN001',3,{'salary':'Not published'},'Removed unsupported salary')
        research=c.jobs(self.db)[0]['research']
        self.assertEqual(research['checked_on'],'')
        self.assertIn('https://example.org/current',research['evidence'])
        self.assertEqual({k:research[k] for k in c.DEADLINE},deadline)
        c.correct_research(self.db,'SYN001',4,dict.fromkeys(c.DEADLINE,''),'Removed outdated deadline')
        self.assertTrue(all(c.jobs(self.db)[0]['research'][k]=='' for k in c.DEADLINE))
        self.assertIn('https://example.org/deadline',c.jobs(self.db)[0]['research']['evidence'])
        self.assertEqual([tuple(r) for r in self.db.execute('SELECT * FROM personal')],personal)
        audit=json.loads(self.db.execute("SELECT detail FROM audit WHERE action='manual_research_correction' ORDER BY id LIMIT 1").fetchone()[0])
        self.assertEqual(audit['source_review'],review)
        self.assertEqual(audit['checked_on'],'2026-11-01')

    def test_manual_review_invalid_or_partial_is_atomic_and_noop_is_unchanged(self):
        self.seed();before=self.path.read_bytes()
        deadline={'deadline_on':'2026-12-01','deadline_source_url':'https://example.org/deadline',
                  'deadline_checked_on':'2026-11-01','deadline_note':'Synthetic source note'}
        cases=[({'deadline_on':'2026-12-01'},None),
               (dict(deadline,deadline_source_url='javascript:bad'),None),
               (dict(deadline,deadline_checked_on='2999-01-01'),None),
               (dict(deadline,deadline_on='2026-02-30'),None),
               (dict(deadline,deadline_note=''),None),
               ({'salary':'Changed'},{'url':'https://example.org','checked_on':'2026-02-30'}),
               ({'salary':'Changed'},{'url':'https://example.org','checked_on':'2999-01-01'}),
               ({'salary':'Changed'},{'url':'javascript:bad','checked_on':'2026-11-01'}),
               ({'checked_on':'2026-11-01'},None),({'evidence':'Overwrite history'},None)]
        for patch,review in cases:
            with self.assertRaises(ValueError):c.correct_research(self.db,'SYN001',1,patch,'Invalid synthetic edit',review=review)
            self.assertEqual(self.path.read_bytes(),before)
        result=c.correct_research(self.db,'SYN001',1,{'title':c.jobs(self.db)[0]['research']['title']},'No change')
        self.assertFalse(result['changed']);self.assertEqual(self.path.read_bytes(),before)
        with self.assertRaises(ValueError):
            c.correct_research(self.db,'SYN001',99,deadline,'Stale',review={'url':'https://example.org','checked_on':'2026-11-01'})
        self.assertEqual(self.path.read_bytes(),before)

    def test_manual_correction_invalid_input_noop_and_long_history_never_truncate(self):
        self.seed();before=self.path.read_bytes()
        for patch,reason in [({'notes':'bad'},'Reason'),({'title':''},'Reason'),({'url':'javascript:bad'},'Reason'),({'title':'New'},''),({'title':'New'},'x'*2001)]:
            with self.assertRaises(ValueError):c.correct_research(self.db,'SYN001',1,patch,reason)
            self.assertEqual(self.path.read_bytes(),before)
        result=c.correct_research(self.db,'SYN001',1,{'title':'Synthetic Coordinator'},'No actual change')
        self.assertFalse(result['changed']);self.assertEqual(self.path.read_bytes(),before)
        approved_csv_import(self.db,csv_bytes([row(evidence='x'*50000)]));before=self.path.read_bytes()
        with self.assertRaises(ValueError):c.correct_research(self.db,'SYN001',2,{'title':'New'},'Reason')
        self.assertEqual(self.path.read_bytes(),before)

    def test_research_export_selected_ids_is_explicit_readonly_and_minimal(self):
        c.import_csv(self.db,csv_bytes([row('SYN-A',fit='EXCLUDED-FIT',notes='EXCLUDED-NOTE'),
                                      row('SYN-B',employer='UNSELECTED-EMPLOYER',evidence='UNSELECTED-EVIDENCE'),
                                      row('SYN-C',title='Synthetic third role')]))
        for schema in (2,1):
            if schema==1:
                self.db.execute('DROP TABLE snippets');self.db.execute('PRAGMA user_version=1');self.db.commit()
            before=self.path.read_bytes();target=Path(self.tmp.name)/f'selected-{schema}.json'
            result=subprocess.run([sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(self.path),
                'export-research',str(target),'--id','SYN-C','--id','SYN-A','--id','SYN-A'],capture_output=True)
            self.assertEqual(result.returncode,0,result.stderr)
            raw=target.read_text();document=json.loads(raw)
            self.assertEqual([j['id'] for j in document['jobs']],['SYN-A','SYN-C'])
            self.assertEqual(document['selection'],{'mode':'ids','requested_ids':['SYN-A','SYN-C']})
            self.assertTrue(all(j['research_version']==1 for j in document['jobs']))
            self.assertNotIn('EXCLUDED-',raw);self.assertNotIn('UNSELECTED-',raw)
            self.assertEqual(self.path.read_bytes(),before)
            self.assertEqual(target.stat().st_mode & 0o777,0o600)

    def test_research_export_unknown_selection_fails_without_output_or_source_change(self):
        self.seed();before=self.path.read_bytes();target=Path(self.tmp.name)/'unknown.json'
        for rid in ('UNKNOWN','syn001',''):
            result=subprocess.run([sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(self.path),
                'export-research',str(target),'--id','SYN001','--id',rid],capture_output=True)
            self.assertNotEqual(result.returncode,0)
            self.assertFalse(target.exists());self.assertEqual(self.path.read_bytes(),before)
        self.assertFalse(list(Path(self.tmp.name).glob('.export-*')))
        # Omitting the selector retains the established all-jobs export shape.
        full=c.export_research(self.db)
        self.assertNotIn('selection',full);self.assertEqual(len(full['jobs']),1)

    def test_research_snapshot_builds_versioned_update_not_personal_overwrite(self):
        self.seed();j=c.jobs(self.db)[0]
        c.save_personal(self.db,j['id'],j['personal'],j['personal_version'],'Synthetic protected draft',True)
        item=c.export_research(self.db)['jobs'][0]
        before_personal=self.db.execute('SELECT * FROM personal').fetchall()
        doc=proposal(item['id'],item['research_version'],availability='Synthetic changed availability',checked_on='2026-11-15',evidence='Synthetic updated source')
        pid=c.stage(self.db,doc)['proposal_ids'][0]
        self.assertEqual(c.jobs(self.db)[0]['research_version'],item['research_version'])
        c.resolve(self.db,pid,True)
        self.assertEqual(c.jobs(self.db)[0]['research_version'],item['research_version']+1)
        self.assertEqual(self.db.execute('SELECT * FROM personal').fetchall(),before_personal)
        with self.assertRaises(ValueError):c.stage(self.db,doc)
    def test_research_export_rejects_aliases_and_invalid_sources_without_changes(self):
        self.seed();before=self.path.read_bytes();root=Path(self.tmp.name)
        alias=root/'alias.json';alias.symlink_to(self.path)
        absent=root/'absent.sqlite3';dangling=root/'dangling.json';dangling.symlink_to(absent)
        invalid=root/'invalid.sqlite3';invalid.write_bytes(b'Synthetic non-database')
        foreign=root/'foreign.sqlite3';f=sqlite3.connect(foreign);f.execute('CREATE TABLE other(id)');f.close()
        invalid_before=invalid.read_bytes();foreign_before=foreign.read_bytes()
        cases=[(self.path,self.path),(self.path,alias),(self.path,dangling),
               (absent,root/'missing-source.json'),(invalid,root/'invalid-source.json'),(foreign,root/'foreign-source.json')]
        for source,target in cases:
            with self.subTest(source=source.name,target=target.name):
                result=subprocess.run([sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(source),'export-research',str(target)],capture_output=True)
                self.assertNotEqual(result.returncode,0)
        self.assertEqual(self.path.read_bytes(),before)
        self.assertEqual(invalid.read_bytes(),invalid_before);self.assertEqual(foreign.read_bytes(),foreign_before)
        self.assertFalse(absent.exists());self.assertTrue(alias.is_symlink());self.assertTrue(dangling.is_symlink())
        for name in ('missing-source.json','invalid-source.json','foreign-source.json'):self.assertFalse((root/name).exists())
    def test_viewer_stars_copy_preserves_source_and_personal_data(self):
        self.seed();j=c.jobs(self.db)[0]
        c.save_personal(self.db,j['id'],j['personal'],j['personal_version'],'Synthetic protected draft')
        source=self.path.read_bytes();target=Path(self.tmp.name)/'stars.sqlite3'
        raw=b'["SYN001","UNKNOWN-ID","SYN001"]'
        result=c.copy_viewer_favorites(self.path,target,raw)
        self.assertEqual(result['added_ids'],['SYN001']);self.assertEqual(result['unmatched_ids'],['UNKNOWN-ID'])
        self.assertEqual(self.path.read_bytes(),source)
        copied=c.connect(target)
        try:
            imported=c.jobs(copied)[0];self.assertTrue(imported['viewer_favorite'])
            self.assertEqual(imported['personal'],j['personal']);self.assertEqual(imported['cover_letter_draft'],'Synthetic protected draft')
            c.save_personal(copied,imported['id'],imported['personal'],imported['personal_version'])
            approved_csv_import(copied,csv_bytes([row(title='Changed synthetic research')]))
            pid=c.stage(copied,proposal(version=2))['proposal_ids'][0];c.resolve(copied,pid,True)
            self.assertTrue(c.jobs(copied)[0]['viewer_favorite'])
            next_target=Path(self.tmp.name)/'second.sqlite3'
            repeated=c.copy_viewer_favorites(target,next_target,raw);self.assertEqual(repeated['added_ids'],[])
            empty=Path(self.tmp.name)/'empty.sqlite3';c.copy_viewer_favorites(target,empty,b'[]')
            checked=c.validate_backup(empty);checked.row_factory=sqlite3.Row
            try:self.assertTrue(c.jobs(checked)[0]['viewer_favorite'])
            finally:checked.close()
        finally:copied.close()
        with self.assertRaises(FileExistsError):c.copy_viewer_favorites(self.path,target,raw)
        self.assertEqual(self.path.read_bytes(),source)

    def test_viewer_stars_schema1_source_is_not_migrated(self):
        self.seed()
        self.db.execute('DROP TABLE snippets');self.db.execute('PRAGMA user_version=1');self.db.commit()
        before=self.path.read_bytes();target=Path(self.tmp.name)/'upgraded-copy.sqlite3'
        saved=Path(self.tmp.name)/'before-stars.sqlite3'
        subprocess.run([sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(self.path),'backup',str(saved)],check=True,capture_output=True)
        self.assertEqual(self.path.read_bytes(),before)
        backup=c.validate_backup(saved)
        try:self.assertEqual(backup.execute('PRAGMA user_version').fetchone()[0],1)
        finally:backup.close()
        checked=c.validate_backup(self.path)
        try:self.assertEqual(c.preview_viewer_favorites(checked,['SYN001'])['matched_ids'],['SYN001'])
        finally:checked.close()
        c.copy_viewer_favorites(self.path,target,b'["SYN001"]')
        self.assertEqual(self.path.read_bytes(),before)
        self.assertEqual(self.db.execute('PRAGMA user_version').fetchone()[0],1)
        copied=c.validate_backup(target)
        try:self.assertEqual(copied.execute('PRAGMA user_version').fetchone()[0],2)
        finally:copied.close()
        self.assertEqual(len(list((target.parent/'backups').glob('before-schema2-*'))),1)

    def test_viewer_stars_input_and_preview_never_assume_missing_browser_data(self):
        self.seed();before=self.path.read_bytes()
        for raw in [b'null',b'{}',b'[1]',b'["bad id"]',b'not json',b'\xff',b' '* (1024*1024+1)]:
            with self.subTest(raw=raw[:20]),self.assertRaises(ValueError):c.viewer_favorite_ids(raw)
        self.assertEqual(c.viewer_favorite_ids(b'[]'),[])
        report=c.preview_viewer_favorites(self.db,['SYN001','UNKNOWN'])
        self.assertEqual(report['matched_ids'],['SYN001']);self.assertEqual(report['unmatched_ids'],['UNKNOWN'])
        self.assertEqual(self.path.read_bytes(),before)
        target=Path(self.tmp.name)/'invalid.sqlite3'
        with self.assertRaises(ValueError):c.copy_viewer_favorites(self.path,target,b'null')
        self.assertFalse(target.exists())

    def test_personal_favorite_overrides_legacy_and_survives_imports(self):
        self.seed();j=c.jobs(self.db)[0];self.assertFalse(j['favorite'])
        c.save_personal(self.db,j['id'],j['personal'],j['personal_version'],'Synthetic unchanged draft',True)
        marked=c.jobs(self.db)[0];self.assertTrue(marked['favorite']);self.assertFalse(marked['viewer_favorite'])
        c.save_personal(self.db,marked['id'],marked['personal'],marked['personal_version'],favorite=False)
        unmarked=c.jobs(self.db)[0];self.assertFalse(unmarked['favorite'])
        target=Path(self.tmp.name)/'later-import.sqlite3';c.copy_viewer_favorites(self.path,target,b'["SYN001"]')
        copy=c.connect(target)
        try:
            current=c.jobs(copy)[0];self.assertTrue(current['viewer_favorite']);self.assertFalse(current['favorite'])
            c.save_personal(copy,current['id'],current['personal'],current['personal_version'])
            self.assertFalse(c.jobs(copy)[0]['favorite']) # Old clients omit favorite, preserving the explicit no.
            approved_csv_import(copy,csv_bytes([row(title='Synthetic updated research')]))
            pid=c.stage(copy,proposal(version=2))['proposal_ids'][0];c.resolve(copy,pid,True)
            current=c.jobs(copy)[0];self.assertFalse(current['favorite']);self.assertEqual(current['personal'],j['personal']);self.assertEqual(current['cover_letter_draft'],'Synthetic unchanged draft')
            c.save_personal(copy,current['id'],current['personal'],current['personal_version'],favorite=True)
            self.assertTrue(c.jobs(copy)[0]['favorite'])
        finally:copy.close()
        restored=c.validate_backup(target);restored.row_factory=sqlite3.Row
        try:self.assertTrue(c.jobs(restored)[0]['favorite'])
        finally:restored.close()

    def test_personal_favorite_validation_conflict_and_research_isolation(self):
        self.seed();j=c.jobs(self.db)[0];before=self.db.serialize()
        for value in ['yes',1,[],{}]:
            with self.subTest(value=value),self.assertRaises(ValueError):c.save_personal(self.db,j['id'],j['personal'],1,favorite=value)
        with self.assertRaises(ValueError):c.stage(self.db,proposal(favorite='yes'))
        self.assertEqual(self.db.serialize(),before)
        c.save_personal(self.db,j['id'],j['personal'],1,favorite=True)
        with self.assertRaises(ValueError):c.save_personal(self.db,j['id'],j['personal'],1,favorite=False)
        self.assertTrue(c.jobs(self.db)[0]['favorite'])
        bad={**j['personal'],'favorite':'invalid'};self.db.execute('UPDATE personal SET payload=?',(json.dumps(bad),));self.db.commit()
        with self.assertRaises(ValueError):c.validate_backup(self.path)

    def test_selection_survives_editors_imports_and_restore(self):
        self.seed()
        # Historical stars remain available for provenance after an explicit decision.
        source = Path(self.tmp.name) / 'viewer-copy.sqlite3'
        c.copy_viewer_favorites(self.path, source, b'["SYN001"]')
        db = c.connect(source)
        self.addCleanup(db.close)
        original, = c.jobs(db)
        self.assertEqual(original['selection'], 'saved')
        self.assertTrue(original['viewer_favorite'])
        c.save_personal(db, 'SYN001', original['personal'], original['personal_version'], 'My draft')
        version = original['personal_version'] + 1
        c.save_selection(db, {'id': 'SYN001', 'version': version, 'decision': 'pass'})
        self.assertEqual(c.jobs(db)[0]['research_version'], original['research_version'])
        for echoed_favorite in (None, False):
            current, = c.jobs(db)
            self.assertEqual(current['selection'], 'pass')
            self.assertFalse(current['favorite'])
            c.save_personal(db, 'SYN001', current['personal'], current['personal_version'],
                            favorite=echoed_favorite)
        before_research_writes, = c.jobs(db)
        approved_csv_import(db, csv_bytes([row(title='Changed research', notes='Incoming note')]))
        pid, = c.stage(db, proposal(version=2))['proposal_ids']
        c.resolve(db, pid, True)
        restored = Path(self.tmp.name) / 'restored-selection.sqlite3'
        c.restore(source, restored)
        copy = c.connect(restored)
        self.addCleanup(copy.close)
        recovered, = c.jobs(copy)
        for key in ('selection', 'personal', 'personal_version', 'favorite', 'viewer_favorite', 'cover_letter_draft'):
            self.assertEqual(recovered[key], before_research_writes[key])
        self.assertEqual(recovered['selection'], 'pass')
        self.assertEqual(recovered['personal'], original['personal'])
        self.assertEqual(recovered['cover_letter_draft'], 'My draft')
        self.assertTrue(recovered['viewer_favorite'])
        c.save_personal(copy, 'SYN001', recovered['personal'], recovered['personal_version'], favorite=True)
        self.assertEqual(c.jobs(copy)[0]['selection'], 'saved')
        c.save_selection(copy, {'id': 'SYN001', 'version': recovered['personal_version'] + 1, 'decision': 'undecided'})
        cleared, = c.jobs(copy)
        self.assertEqual(cleared['selection'], 'undecided')
        self.assertFalse(cleared['favorite'])
        self.assertTrue(cleared['viewer_favorite'])

    def test_selection_conflicts_with_concurrent_editor(self):
        self.seed()
        initial, = c.jobs(self.db)
        ready = Barrier(2)

        def save(edit):
            db = c.connect(self.path)
            try:
                ready.wait(timeout=5)
                if edit:
                    c.save_personal(db, initial['id'], initial['personal'], 1, 'Concurrent draft')
                else:
                    c.save_selection(db, {'id': initial['id'], 'version': 1, 'decision': 'pass'})
                return 'saved'
            except c.PersonalConflict:
                return 'conflict'
            finally:
                db.close()

        with ThreadPoolExecutor(max_workers=2) as pool:
            editor_result, selection_result = pool.map(save, (True, False))
        self.assertCountEqual((editor_result, selection_result), ('saved', 'conflict'))
        current, = c.jobs(self.db)
        self.assertEqual(current['personal_version'], 2)
        self.assertEqual(current['selection'], 'pass' if selection_result == 'saved' else 'undecided')
        self.assertEqual(current['cover_letter_draft'], 'Concurrent draft' if editor_result == 'saved' else '')

    def test_selection_is_private_and_invalid_backups_cannot_restore(self):
        self.seed()
        original, = c.jobs(self.db)
        for field in ('decision', 'selection', 'declined'):
            with self.subTest(field=field), self.assertRaises(ValueError):
                c.stage(self.db, proposal(**{field: 'pass'}))
        c.save_selection(self.db, {'id': original['id'], 'version': 1, 'decision': 'pass'})
        exported, = c.export_research(self.db, [original['id']])['jobs']
        for field in ('favorite', 'declined', 'decision', 'selection'):
            self.assertNotIn(field, exported)
            self.assertNotIn(field, exported['research'])
        for malformed in ({'declined': 'sometimes'}, {'declined': 'yes', 'favorite': 'yes'}, {'declined': 'yes'}):
            with self.subTest(malformed=malformed):
                with self.db:
                    self.db.execute('UPDATE personal SET payload=?', (c.dump({**original['personal'], **malformed}),))
                destination = Path(self.tmp.name) / 'invalid-selection.sqlite3'
                with self.assertRaises(ValueError):
                    c.restore(self.path, destination)
                self.assertFalse(destination.exists())

    def seed(self):
        return c.import_csv(self.db,csv_bytes([row()]),'synthetic.csv')
    def test_restore_rejects_bad_application_payloads_before_creating_copy(self):
        self.seed();c.stage(self.db,proposal())
        before=self.db.serialize();source=Path(self.tmp.name)/'corrupt.sqlite3'
        mutations=[
            ("UPDATE jobs SET research=?",'{broken'),
            ("UPDATE jobs SET research=?",'[]'),
            ("UPDATE jobs SET research=?",json.dumps({'employer':'Synthetic','title':'Test'})),
            ("UPDATE jobs SET research=?",json.dumps({**c.jobs(self.db)[0]['research'],'title':123})),
            ("UPDATE personal SET payload=?",'{private synthetic secret broken'),
            ("UPDATE personal SET payload=?",'[]'),
            ("UPDATE personal SET payload=?",json.dumps({**c.jobs(self.db)[0]['personal'],'cover_letter_draft':42})),
            ("UPDATE jobs SET version=?",0),
            ("UPDATE proposals SET sources=?",'{}'),
            ("UPDATE proposals SET patch=?",'null'),
            ("UPDATE proposals SET sources=?",json.dumps([{'url':42,'checked_at':'2026-11-15','note':'Test'}])),
            ("UPDATE proposals SET state=?",'unexpected'),
            ("UPDATE proposals SET created_at=?",b'binary instead of text'),
            ("UPDATE imports SET source_name=?",b'binary instead of text'),
        ]
        for sql,value in mutations:
            with self.subTest(sql=sql,value_type=type(value).__name__):
                source.write_bytes(before);bad=sqlite3.connect(source);bad.execute(sql,(value,));bad.commit();bad.close()
                raw=source.read_bytes();destination=Path(self.tmp.name)/'must-not-exist.sqlite3'
                with self.assertRaises(ValueError) as cm:c.restore(source,destination)
                self.assertIn('Nutzdaten',str(cm.exception));self.assertNotIn('private synthetic secret',str(cm.exception))
                self.assertFalse(destination.exists())
                with self.assertRaises(ValueError):c.restore_uploaded_copy(self.db,{'sqlite_base64':base64.b64encode(raw).decode()})
                self.assertEqual(source.read_bytes(),raw);self.assertEqual(self.db.serialize(),before)
        self.assertFalse(list(Path(self.tmp.name).glob('restored-*')))
        self.assertFalse(list(Path(self.tmp.name).glob('.restore-check-*')))

    def make_v1(self):
        old=c.connect(Path(self.tmp.name)/'old.sqlite3')
        c.init(old)
        c.import_csv(old,csv_bytes([row()]),'synthetic.csv')
        # Build a legacy fixture without relying on the current import migration path.
        with old:
            old.execute('DROP TABLE snippets')
            old.execute('PRAGMA user_version=1')
        return old

    def test_schema1_migration_backup_and_old_restore(self):
        old=self.make_v1();before=old.serialize();path=Path(self.tmp.name)/'old.sqlite3'
        original={t:[tuple(r) for r in old.execute('SELECT * FROM '+t)] for t in c.SCHEMA_V1}
        copy=c.restore_uploaded_copy(self.db,{'sqlite_base64':base64.b64encode(before).decode()})
        self.assertNotIn('snippets',copy['counts'])
        restored=c.validate_backup(copy['path']);self.assertEqual(restored.execute('PRAGMA user_version').fetchone()[0],1);restored.close()
        c.init(old);self.assertEqual(old.execute('PRAGMA user_version').fetchone()[0],2)
        self.assertEqual(c.snippets(old),[])
        for table in c.SCHEMA_V1:self.assertEqual([tuple(r) for r in old.execute('SELECT * FROM '+table)],original[table])
        backups=list((path.parent/'backups').glob('before-schema2-*'));self.assertEqual(len(backups),1)
        checked=c.validate_backup(backups[0]);self.assertEqual(checked.execute('PRAGMA user_version').fetchone()[0],1);checked.close()
        after=old.serialize();c.init(old);self.assertEqual(old.serialize(),after);self.assertEqual(len(list((path.parent/'backups').glob('before-schema2-*'))),1)
        old.close()

    def test_migration_failure_leaves_old_schema_unchanged(self):
        old=self.make_v1();before=old.serialize()
        with patch('cockpit.backup',side_effect=OSError('Synthetic failure')):
            with self.assertRaises(OSError):c.init(old)
        self.assertEqual(old.serialize(),before)
        with patch.dict(c.SCHEMA,{'snippets':'CREATE TABLE invalid ('}):
            with self.assertRaises(sqlite3.Error):c.init(old)
        self.assertEqual(old.serialize(),before);self.assertEqual(old.execute('PRAGMA user_version').fetchone()[0],1)
        old.close()

    def test_documented_first_use_copy_roundtrip_preserves_original(self):
        old=self.make_v1();source=Path(self.tmp.name)/'old.sqlite3'
        c.save_personal(old,'SYN001',c.jobs(old)[0]['personal'],1,'Synthetic first-use draft')
        c.stage(old,proposal())
        original={t:[tuple(r) for r in old.execute('SELECT * FROM '+t)] for t in c.SCHEMA_V1}
        old.close();source_bytes=source.read_bytes()
        saved=Path(self.tmp.name)/'first-backup.sqlite3'
        work=Path(self.tmp.name)/'working.sqlite3'
        def cli(db,*args,check=True):
            return subprocess.run([sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(db),*map(str,args)],check=check,capture_output=True)
        cli(source,'backup',saved);saved_bytes=saved.read_bytes()
        cli(work,'restore',saved)
        for path in (source,saved,work):
            checked=c.validate_backup(path)
            try:
                self.assertEqual(checked.execute('PRAGMA user_version').fetchone()[0],1)
                for table in c.SCHEMA_V1:
                    self.assertEqual(checked.execute('SELECT * FROM '+table).fetchall(),original[table])
            finally:checked.close()
        # Read-only export must not be used as an implicit migration command.
        exported=json.loads(cli(work,'export-json').stdout)
        self.assertEqual(exported['jobs'][0]['cover_letter_draft'],'Synthetic first-use draft')
        db=c.connect(work)
        try:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0],1)
            c.init(db)  # Explicitly exercise the initialization used by serve.
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0],2)
            for table in c.SCHEMA_V1:
                self.assertEqual([tuple(r) for r in db.execute('SELECT * FROM '+table)],original[table])
            self.assertEqual(c.snippets(db),[])
            j=c.jobs(db)[0];p=dict(j['personal']);p['next_step']='Synthetic working-copy edit'
            c.save_personal(db,j['id'],p,j['personal_version'],j['cover_letter_draft'],True)
            c.save_snippet(db,{'id':None,'title':'Synthetic library','body':'Synthetic reusable text','version':0})
        finally:db.close()
        cli(work,'export-json')
        migrations=list((work.parent/'backups').glob('before-schema2-*'))
        self.assertEqual(len(migrations),1)
        latest=Path(self.tmp.name)/'working-backup.sqlite3';recovered=Path(self.tmp.name)/'recovered.sqlite3'
        cli(work,'backup',latest);cli(recovered,'restore',latest)
        a=c.validate_backup(work);b=c.validate_backup(recovered)
        try:
            for table in c.SCHEMA:self.assertEqual(a.execute('SELECT * FROM '+table).fetchall(),b.execute('SELECT * FROM '+table).fetchall())
        finally:a.close();b.close()
        self.assertNotEqual(cli(source,'backup',saved,check=False).returncode,0)
        self.assertNotEqual(cli(work,'restore',saved,check=False).returncode,0)
        self.assertEqual(source.read_bytes(),source_bytes)
        self.assertEqual(saved.read_bytes(),saved_bytes)

    def test_snippets_persist_conflicts_and_full_backup(self):
        self.seed();original=c.jobs(self.db)
        item=c.save_snippet(self.db,{'id':None,'version':0,'title':' Synthetic block ','body':'  Exact synthetic text\nSecond line  '})
        self.assertEqual(item['title'],'Synthetic block');self.assertEqual(item['version'],1)
        changed=c.save_snippet(self.db,{**item,'body':'Updated synthetic block'})
        self.assertEqual(changed['version'],2)
        with self.assertRaises(ValueError):c.save_snippet(self.db,item)
        self.assertEqual(c.snippets(self.db)[0]['body'],'Updated synthetic block')
        self.assertEqual(c.jobs(self.db),original)
        source=Path(self.tmp.name)/'snippets.sqlite3';target=Path(self.tmp.name)/'snippets-restored.sqlite3'
        c.backup(self.db,source);c.restore(source,target);db=c.connect(target)
        try:self.assertEqual(c.snippets(db),c.snippets(self.db))
        finally:db.close()
        approved_csv_import(self.db,csv_bytes([row(title='Updated research')]),'reimport.csv')
        pid=c.stage(self.db,proposal(version=2))['proposal_ids'][0];c.resolve(self.db,pid,True)
        self.assertEqual(c.snippets(self.db)[0]['body'],'Updated synthetic block')

    def test_snippet_validation_and_bad_backup(self):
        good={'id':None,'version':0,'title':'Synthetic','body':'Test'}
        for bad in ({**good,'title':''},{**good,'title':'x'*121},{**good,'body':' '},{**good,'body':'x'*10001},{**good,'body':42},{**good,'version':True},{**good,'extra':'No'}):
            with self.assertRaises(ValueError):c.save_snippet(self.db,bad)
        self.assertEqual(c.snippets(self.db),[])
        item=c.save_snippet(self.db,good)
        with self.db:self.db.execute('UPDATE snippets SET body=?',(b'binary',))
        source=Path(self.tmp.name)/'bad-snippet.sqlite3';c.backup(self.db,source)
        with self.assertRaises(ValueError):c.validate_backup(source)

    def test_restore_masks_sqlite_schema_diagnostics(self):
        self.seed();before=self.db.serialize();source=Path(self.tmp.name)/'bad-schema.sqlite3'
        source.write_bytes(before)
        marker='SYNTHETIC_PRIVATE_SCHEMA_MARKER'
        bad=sqlite3.connect(source);bad.execute('PRAGMA writable_schema=ON')
        bad.execute("UPDATE sqlite_master SET name=?,sql='invalid SQL' WHERE name='jobs'",(marker,))
        bad.commit();bad.close();raw=source.read_bytes()
        # Confirm the fixture actually triggers the information-bearing SQLite error.
        probe=sqlite3.connect(source)
        try:
            with self.assertRaises(sqlite3.DatabaseError) as cm:probe.execute('PRAGMA integrity_check')
            self.assertIn(marker,str(cm.exception))
        finally:probe.close()
        destination=Path(self.tmp.name)/'must-not-exist.sqlite3'
        for operation in (lambda:c.restore(source,destination),lambda:c.restore_uploaded_copy(self.db,{'sqlite_base64':base64.b64encode(raw).decode()})):
            with self.assertRaises(ValueError) as cm:operation()
            self.assertNotIn(marker,str(cm.exception));self.assertIn('Keine Kopie',str(cm.exception))
        self.assertEqual(source.read_bytes(),raw);self.assertEqual(self.db.serialize(),before)
        self.assertFalse(destination.exists());self.assertFalse(list(Path(self.tmp.name).glob('restored-*')))
        self.assertFalse(list(Path(self.tmp.name).glob('.restore-check-*')))

    def test_restore_rejects_incomplete_new_and_blank_update_proposals(self):
        self.seed()
        document=proposal('NEW-SYN',0,employer='New synthetic employer',title='New synthetic role',url='https://example.org/new',evidence='Synthetic only')
        c.stage(self.db,document);before=self.db.serialize();source=Path(self.tmp.name)/'bad-proposal.sqlite3'
        valid=document['proposals'][0]['research']
        cases=[(0,{k:v for k,v in valid.items() if k!=missing}) for missing in ('employer','title','url','evidence')]
        cases += [(0,{**valid,key:' '}) for key in ('employer','title','evidence')]
        cases += [(1,{'employer':' '}),(1,{'title':''})]
        for version,patch in cases:
            with self.subTest(version=version,patch=patch):
                source.write_bytes(before);bad=sqlite3.connect(source)
                bad.execute('UPDATE proposals SET base_version=?,patch=?',(version,json.dumps(patch)));bad.commit();bad.close()
                raw=source.read_bytes();destination=Path(self.tmp.name)/'must-not-exist.sqlite3'
                with self.assertRaises(ValueError):c.restore(source,destination)
                with self.assertRaises(ValueError):c.restore_uploaded_copy(self.db,{'sqlite_base64':base64.b64encode(raw).decode()})
                self.assertFalse(destination.exists());self.assertEqual(source.read_bytes(),raw)
        self.assertEqual(self.db.serialize(),before)
        self.assertFalse(list(Path(self.tmp.name).glob('restored-*')));self.assertFalse(list(Path(self.tmp.name).glob('.restore-check-*')))

    def test_accept_rechecks_core_proposal_requirements(self):
        self.seed()
        doc=proposal('NEW-SYN',0,employer='New synthetic employer',title='New synthetic role',url='https://example.org/new',evidence='Synthetic only')
        pid=c.stage(self.db,doc)['proposal_ids'][0]
        with self.db:self.db.execute('UPDATE proposals SET patch=? WHERE id=?',(json.dumps({'title':'Incomplete synthetic'}),pid))
        before=self.db.serialize()
        with self.assertRaises(ValueError):c.resolve(self.db,pid,True)
        self.assertEqual(self.db.serialize(),before)
        self.assertEqual(c.resolve(self.db,pid,False)['state'],'rejected')

    def test_restore_valid_new_proposal_can_be_accepted(self):
        self.seed()
        doc=proposal('NEW-SYN',0,employer='New synthetic employer',title='New synthetic role',url='https://example.org/new',evidence='Synthetic only')
        pid=c.stage(self.db,doc)['proposal_ids'][0]
        source=Path(self.tmp.name)/'valid-new.sqlite3';target=Path(self.tmp.name)/'restored-new.sqlite3'
        c.backup(self.db,source);c.restore(source,target)
        restored=c.connect(target)
        try:
            c.resolve(restored,pid,True)
            job=next(j for j in c.jobs(restored) if j['id']=='NEW-SYN')
            self.assertEqual(job['research']['employer'],'New synthetic employer')
            self.assertEqual(job['personal'],dict.fromkeys(c.PERSONAL,''))
        finally:restored.close()

    def test_restore_accepts_legacy_no_draft_and_historical_source_dates(self):
        self.seed();doc=proposal();doc['proposals'][0]['sources'][0]['checked_at']='2026-1-1'
        c.stage(self.db,doc);source=Path(self.tmp.name)/'legacy.sqlite3';c.backup(self.db,source)
        checked=c.validate_backup(source)
        try:self.assertEqual(checked.execute('SELECT COUNT(*) FROM jobs').fetchone()[0],1)
        finally:checked.close()
        self.assertEqual(c.jobs(self.db)[0]['cover_letter_draft'],'')

    def test_uploaded_restore_creates_new_copy_and_preserves_active(self):
        self.seed();c.save_personal(self.db,'SYN001',c.jobs(self.db)[0]['personal'],1,'Private synthetic draft')
        c.stage(self.db,proposal())
        before=self.db.serialize();body={'sqlite_base64':base64.b64encode(before).decode()}
        first=c.restore_uploaded_copy(self.db,body);second=c.restore_uploaded_copy(self.db,body)
        self.assertTrue(first['active_unchanged']);self.assertEqual(first['counts']['jobs'],1)
        self.assertNotEqual(first['path'],second['path']);self.assertNotEqual(Path(first['path']),self.path)
        restored=c.validate_backup(first['path'])
        try:
            for table in c.SCHEMA:self.assertEqual([tuple(r) for r in self.db.execute('SELECT * FROM '+table)],restored.execute('SELECT * FROM '+table).fetchall())
        finally:restored.close()
        self.assertEqual(self.db.serialize(),before)
        self.assertFalse(list(Path(self.tmp.name).glob('.restore-check-*')))
        self.assertEqual(Path(first['path']).stat().st_mode & 0o777,0o600)

    def test_uploaded_restore_invalid_input_leaves_no_copy(self):
        self.seed();before=self.db.serialize();body={'sqlite_base64':base64.b64encode(before).decode()}
        for bad in [{},{'sqlite_base64':123},{'sqlite_base64':'!bad!'}, {'sqlite_base64':base64.b64encode(b'not sqlite').decode()}, {**body,'path':str(self.path)}]:
            with self.assertRaises(ValueError):c.restore_uploaded_copy(self.db,bad)
        with patch('cockpit.MAX_RESTORE_BYTES',1):
            with self.assertRaises(ValueError):c.restore_uploaded_copy(self.db,body)
        bad_db=sqlite3.connect(':memory:');bad_db.execute('CREATE TABLE not_cockpit (id TEXT)')
        try:
            with self.assertRaises(ValueError):c.restore_uploaded_copy(self.db,{'sqlite_base64':base64.b64encode(bad_db.serialize()).decode()})
        finally:bad_db.close()
        self.assertEqual(self.db.serialize(),before)
        self.assertEqual(list(Path(self.tmp.name).glob('restored-*')),[])
        self.assertEqual(list(Path(self.tmp.name).glob('.restore-check-*')),[])

    def test_migration_all_fields_and_multiline(self):
        original=row(notes='Multi\nline, "quoted" ä',fit='Some\nresearch')
        result=c.import_csv(self.db,csv_bytes([original]))
        self.assertEqual(result['added'],1)
        job=c.jobs(self.db)[0]
        self.assertEqual({'id':job['id'],**job['research'],**job['personal']},original)
        self.assertFalse(set(job['research']) & set(c.PERSONAL))
    def test_reimport_preserves_personal_and_missing_rows(self):
        c.import_csv(self.db,csv_bytes([row(),row('SYN002')]))
        personal={**c.jobs(self.db)[0]['personal'],'notes':'Actually mine','priority':'Top','application_status':'Kontaktiert'}
        c.save_personal(self.db,'SYN001',personal,1)
        result=approved_csv_import(self.db,csv_bytes([row(title='New research',notes='Overwrite attempt')]))
        self.assertEqual(result['updated'],1)
        self.assertEqual(len(c.jobs(self.db)),2)
        self.assertEqual(c.jobs(self.db)[0]['personal'],personal)
    def test_research_reimport_creates_full_prechange_backup(self):
        self.seed();pid=c.stage(self.db,proposal())['proposal_ids'][0]
        personal={**c.jobs(self.db)[0]['personal'],'notes':'Preserve me'}
        c.save_personal(self.db,'SYN001',personal,1)
        before={table:[tuple(r) for r in self.db.execute('SELECT * FROM '+table)] for table in c.SCHEMA}
        result=approved_csv_import(self.db,csv_bytes([row(title='New research')]))
        source=Path(self.tmp.name)/'backups'/result['pre_import_backup']
        restored=c.validate_backup(source)
        for table in c.SCHEMA:
            self.assertEqual(before[table],restored.execute('SELECT * FROM '+table).fetchall())
        restored.close()
        self.assertEqual(c.jobs(self.db)[0]['personal'],personal)
        self.assertEqual(c.jobs(self.db)[0]['research']['title'],'New research')
    def test_failed_preimport_backup_aborts_import(self):
        self.seed();before=c.jobs(self.db)
        with patch('cockpit.backup',side_effect=OSError('Synthetic disk failure')):
            with self.assertRaises(OSError):approved_csv_import(self.db,csv_bytes([row(title='Must not apply')]))
        self.assertEqual(c.jobs(self.db),before)
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM imports').fetchone()[0],1)
    def test_idempotent_csv(self):
        self.seed();result=self.seed()
        self.assertEqual(result,{'rows':1,'added':0,'updated':0,'unchanged':1})
        self.assertEqual(c.jobs(self.db)[0]['research_version'],1)
    def test_csv_validation_atomic(self):
        self.seed()
        for data in [csv_bytes([row(title='Mutated'),row()]),b'id,title\n1,broken',csv_bytes([row('bad id')]),csv_bytes([row(url='javascript:alert(1)')]),csv_bytes([row(title='')])]:
            with self.assertRaises(ValueError):c.import_csv(self.db,data)
        self.assertEqual(c.jobs(self.db)[0]['research']['title'],'Synthetic Coordinator')
    def test_personal_optimistic_lock(self):
        self.seed();p=c.jobs(self.db)[0]['personal'];c.save_personal(self.db,'SYN001',p,1)
        with self.assertRaises(ValueError):c.save_personal(self.db,'SYN001',p,1)
        with self.assertRaises(ValueError):c.save_personal(self.db,'SYN001',{**p,'title':'not personal'},2)
    def test_stage_never_applies_and_accept_is_one_shot(self):
        self.seed();before=c.jobs(self.db)[0];pid=c.stage(self.db,proposal())['proposal_ids'][0]
        self.assertEqual(c.jobs(self.db)[0],before)
        c.resolve(self.db,pid,True);after=c.jobs(self.db)[0]
        self.assertEqual(after['personal'],before['personal']);self.assertEqual(after['research']['title'],'Updated synthetic title')
        self.assertEqual(c.proposals(self.db)[0]['sources'][0]['url'],'https://example.org/job')
        with self.assertRaises(ValueError):c.resolve(self.db,pid,True)
    def test_new_proposal_duplicate_requires_explicit_current_confirmation(self):
        self.seed();personal=c.jobs(self.db)[0]['personal'];c.save_personal(self.db,'SYN001',personal,1,'Protected draft')
        before=c.jobs(self.db)[0]
        doc=proposal('AGENT-NEW',0,employer='Different name',title='Different role',url='http://example.org/job/#fragment',evidence='Synthetic only')
        pid=c.stage(self.db,doc)['proposal_ids'][0]
        self.assertEqual(len(c.jobs(self.db)),1)
        self.assertEqual(c.proposals(self.db)[0]['duplicates'][0]['id'],'SYN001')
        with self.assertRaises(c.DuplicateWarning):c.resolve(self.db,pid,True)
        self.assertEqual(c.proposals(self.db)[0]['state'],'pending')
        with self.assertRaises(c.DuplicateWarning):c.resolve(self.db,pid,True,['wrong-id'])
        c.resolve(self.db,pid,True,['SYN001'])
        self.assertEqual(next(j for j in c.jobs(self.db) if j['id']=='SYN001'),before)
        added=next(j for j in c.jobs(self.db) if j['id']=='AGENT-NEW')
        self.assertEqual(added['personal'],dict.fromkeys(c.PERSONAL,''));self.assertEqual(added['cover_letter_draft'],'')
        self.assertEqual(json.loads(self.db.execute("SELECT detail FROM audit WHERE action='proposal_accepted'").fetchone()[0])['duplicate_ids_explicitly_confirmed'],['SYN001'])

    def test_duplicate_proposals_in_batch_recheck_after_first_accept(self):
        first=proposal('AGENT-A',0,employer='Synthetic Firm',title='New Role',url='https://example.org/a',evidence='Test')
        second=proposal('AGENT-B',0,employer=' synthetic   firm ',title='NEW role',url='https://example.org/b',evidence='Test')
        first['proposals']+=second['proposals']
        a,b=c.stage(self.db,first)['proposal_ids'];c.resolve(self.db,a,True)
        with self.assertRaises(c.DuplicateWarning):c.resolve(self.db,b,True)
        c.resolve(self.db,b,False)
        self.assertEqual([j['id'] for j in c.jobs(self.db)],['AGENT-A'])

    def test_proposal_duplicate_refresh_across_connections(self):
        self.seed()
        pid=c.stage(self.db,proposal('AGENT-A',0,employer='New',title='New',url='https://example.org/job',evidence='Test'))['proposal_ids'][0]
        with self.assertRaises(c.DuplicateWarning):c.resolve(self.db,pid,True)
        other=c.connect(self.path)
        try:
            c.import_csv(other,csv_bytes([row('OTHER')]))
            with self.assertRaises(c.DuplicateWarning) as cm:c.resolve(self.db,pid,True,['SYN001'])
            self.assertEqual({m['id'] for m in cm.exception.matches},{'SYN001','OTHER'})
            self.assertEqual(len(c.jobs(self.db)),2)
            c.resolve(self.db,pid,True,['SYN001','OTHER'])
        finally:other.close()

    def test_update_proposal_duplicate_warning_and_reject_preserve_jobs(self):
        c.import_csv(self.db,csv_bytes([row(),row('OTHER',title='Other title',url='https://example.org/other')]))
        before=c.jobs(self.db)
        pid=c.stage(self.db,proposal(title='Other title',url='https://example.org/other'))['proposal_ids'][0]
        with self.assertRaises(c.DuplicateWarning):c.resolve(self.db,pid,True)
        c.resolve(self.db,pid,False)
        self.assertEqual(c.jobs(self.db),before)

    def test_new_job_accepted_without_personal_defaults(self):
        doc=proposal(version=0,employer='New Synthetic',title='Synthetic Role',url='https://example.org/role',evidence='Not a real opening')
        pid=c.stage(self.db,doc)['proposal_ids'][0];self.assertEqual(c.jobs(self.db),[])
        c.resolve(self.db,pid,True);self.assertEqual(c.jobs(self.db)[0]['personal'],dict.fromkeys(c.PERSONAL,''))
    def test_reject_does_not_change_jobs(self):
        self.seed();before=c.jobs(self.db);pid=c.stage(self.db,proposal())['proposal_ids'][0]
        c.resolve(self.db,pid,False);self.assertEqual(c.jobs(self.db),before)
    def test_stale_proposal(self):
        self.seed();pid=c.stage(self.db,proposal())['proposal_ids'][0]
        approved_csv_import(self.db,csv_bytes([row(title='Changed through deliberate CSV import')]))
        with self.assertRaises(ValueError):c.resolve(self.db,pid,True)
        self.assertEqual(c.proposals(self.db)[0]['state'],'pending')
    def test_bad_proposal_shapes_and_sources(self):
        self.seed()
        docs=[proposal(notes='Not allowed'),proposal(version=0),proposal(version=4)]
        for bad in [123,None,'javascript:alert(1)','https://name:password@example.org/']:
            doc=proposal();doc['proposals'][0]['sources'][0]['url']=bad;docs.append(doc)
        doc=proposal();doc['proposals'][0]['sources'][0]['checked_at']='yesterday';docs.append(doc)
        for doc in docs:
            with self.assertRaises(ValueError):c.stage(self.db,doc)
        self.assertEqual(c.proposals(self.db),[])
    def test_stage_transaction_rolls_back_whole_batch(self):
        self.seed();doc=proposal();doc['proposals'].append(proposal('SYN002')['proposals'][0])
        with self.assertRaises(ValueError):c.stage(self.db,doc)
        self.assertEqual(c.proposals(self.db),[])
    def test_pending_duplicate_prevention(self):
        self.seed();c.stage(self.db,proposal())
        with self.assertRaises(ValueError):c.stage(self.db,proposal())
        self.assertEqual(len(c.proposals(self.db)),1)
    def test_draft_persists_exactly_and_backup_restores(self):
        self.seed();j=c.jobs(self.db)[0];draft='Sehr geehrte Damen und Herren,\n\nSynthetischer Entwurf <kein HTML>.\n'
        c.save_personal(self.db,'SYN001',j['personal'],1,draft)
        another=c.connect(self.path);self.assertEqual(c.jobs(another)[0]['cover_letter_draft'],draft);another.close()
        source=Path(self.tmp.name)/'draft.sqlite3';target=Path(self.tmp.name)/'draft-restored.sqlite3';c.backup(self.db,source);c.restore(source,target)
        restored=c.connect(target);self.assertEqual(c.jobs(restored)[0]['cover_letter_draft'],draft);restored.close()
        self.assertNotIn(draft.encode(),c.export_csv(self.db))
    def test_draft_preserved_by_other_personal_save_csv_and_proposal(self):
        self.seed();p=c.jobs(self.db)[0]['personal'];c.save_personal(self.db,'SYN001',p,1,'Protected draft')
        p['notes']='Changed note';c.save_personal(self.db,'SYN001',p,2)
        approved_csv_import(self.db,csv_bytes([row(title='Updated research')]))
        pid=c.stage(self.db,proposal(version=2,title='Accepted research'))['proposal_ids'][0];c.resolve(self.db,pid,True)
        self.assertEqual(c.jobs(self.db)[0]['cover_letter_draft'],'Protected draft');self.assertEqual(c.jobs(self.db)[0]['personal']['notes'],'Changed note')
        with self.assertRaises(ValueError):c.stage(self.db,proposal(version=3,cover_letter_draft='Agent overwrite'))
    def test_draft_conflicts_and_invalid_values_do_not_change_data(self):
        self.seed();p=c.jobs(self.db)[0]['personal'];c.save_personal(self.db,'SYN001',p,1,'First')
        with self.assertRaises(ValueError):c.save_personal(self.db,'SYN001',p,1,'Stale overwrite')
        for draft in [123,'x'*50001,'bad\x00text']:
            with self.assertRaises(ValueError):c.save_personal(self.db,'SYN001',p,2,draft)
        self.assertEqual(c.jobs(self.db)[0]['cover_letter_draft'],'First')
        c.save_personal(self.db,'SYN001',p,2,'');self.assertEqual(c.jobs(self.db)[0]['cover_letter_draft'],'')
    def manual(self, **changes):
        return {'employer':'Manual Synthetic','title':'Manual Role','url':'https://example.org/manual','location':'Frankfurt','employment':'Ungeprüft','priority':'Test','notes':'  Keep exact notes\n','next_step':'Check source',**changes}
    def test_manual_create_persists_separate_state_with_stable_id(self):
        self.seed();old=c.jobs(self.db)[0]
        result=c.create_manual(self.db,self.manual());rid=result['id'];self.assertRegex(rid,r'^LOCAL-[A-F0-9]{16}$')
        new=next(j for j in c.jobs(self.db) if j['id']==rid)
        self.assertEqual(new['personal']['notes'],'  Keep exact notes\n');self.assertEqual(new['personal']['application_status'],'Gesammelt');self.assertEqual(new['personal']['followup_on'],'')
        self.assertEqual(new['research']['availability'],'Ungeprüft');self.assertEqual(new['research']['checked_on'],'');self.assertEqual(new['research']['employer'],'Manual Synthetic')
        self.assertEqual(next(j for j in c.jobs(self.db) if j['id']=='SYN001'),old)
        another=c.connect(self.path);self.assertEqual(next(j for j in c.jobs(another) if j['id']==rid),new);another.close()
    def test_manual_optional_research_preserves_qualifiers(self):
        optional = {'work_model': '  Hybrid nach Einarbeitung  ', 'hours': '32–40 Stunden', 'salary': 'Bis 60.000 EUR'}
        fields = self.manual(**optional)
        for bad in ({**fields, 'hours': 30}, {**fields, 'selection': 'saved'}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                c.create_manual(self.db, bad)
        c.create_manual(self.db, fields)
        current, = c.jobs(self.db)
        for key, value in optional.items():
            self.assertEqual(current['research'][key], value.strip())
            self.assertNotIn(key, current['personal'])
        self.assertEqual(current['selection'], 'undecided')
        self.assertEqual(current['research']['checked_on'], '')
    def test_manual_followup_stays_personal(self):
        for value in ('2026-02-30', '2026-11-5', '0999-12-31', 'tomorrow', 20261126):
            with self.subTest(value=value), self.assertRaises(ValueError):
                c.create_manual(self.db,self.manual(followup_on=value))
        self.assertEqual(c.jobs(self.db),[])
        c.create_manual(self.db,self.manual(followup_on='2026-11-26'))
        job, = c.jobs(self.db)
        self.assertEqual(job['personal']['followup_on'], '2026-11-26')
        self.assertNotIn('followup_on', job['research'])
        self.assertEqual(job['research'].get('deadline_on', ''), '')
    def test_manual_duplicate_warns_then_explicitly_creates_separate_id(self):
        first=c.create_manual(self.db,self.manual())['id'];before=c.jobs(self.db)
        with self.assertRaises(c.DuplicateWarning) as cm:c.create_manual(self.db,self.manual(employer='MANUAL  SYNTHETIC',url='http://example.org/manual/'))
        self.assertEqual(c.jobs(self.db),before);self.assertEqual(cm.exception.matches[0]['id'],first)
        result=c.create_manual(self.db,self.manual(),[first]);self.assertNotEqual(result['id'],first);self.assertEqual(len(c.jobs(self.db)),2)
        self.assertEqual(next(j for j in c.jobs(self.db) if j['id']==first),before[0])
    def test_manual_duplicate_confirmation_rechecked(self):
        first=c.create_manual(self.db,self.manual())['id'];second=c.create_manual(self.db,self.manual(),[first])['id']
        with self.assertRaises(c.DuplicateWarning) as cm:c.create_manual(self.db,self.manual(),[first])
        self.assertEqual({m['id'] for m in cm.exception.matches},{first,second});self.assertEqual(len(c.jobs(self.db)),2)
    def test_manual_validation_and_missing_source(self):
        for changes in [{'employer':''},{'title':'  '},{'url':'javascript:alert(1)'},{'id':'SYN001'},{'notes':42}]:
            with self.assertRaises(ValueError):c.create_manual(self.db,self.manual(**changes))
        self.assertEqual(c.jobs(self.db),[])
        c.create_manual(self.db,self.manual(url=''));self.assertIn('Kein Quellenlink',c.jobs(self.db)[0]['research']['evidence'])

    def test_manual_language_only_initializes_app_authored_text(self):
        fields = self.manual(url='', title='Heute', notes='Gesammelt')
        with self.assertRaisesRegex(ValueError, 'Sprache'):
            c.create_manual(self.db, fields, language='unsupported')
        self.assertEqual(c.jobs(self.db), [])
        c.create_manual(self.db, fields, language='en')
        job = c.jobs(self.db)[0]
        self.assertEqual(job['research']['title'], 'Heute')
        self.assertEqual(job['personal']['notes'], 'Gesammelt')
        self.assertEqual(job['personal']['application_status'], 'Collected')
        self.assertEqual(job['research']['availability'], 'Unverified')
        self.assertIn('No source link provided', job['research']['evidence'])

    def deadline(self, **changes):
        return {'deadline_on':'2026-11-30','deadline_source_url':'https://example.org/job','deadline_checked_on':'2026-11-15','deadline_note':'Synthetic original explicitly says November 30',**changes}
    def test_restored_pending_deadlines_require_matching_provenance(self):
        self.seed();pid=c.stage(self.db,proposal(**self.deadline()))['proposal_ids'][0]
        invalid=[{'deadline_on':'2026-11-30'},self.deadline(deadline_on='2026-02-30'),self.deadline(deadline_source_url='https://example.org/mismatch'),self.deadline(deadline_checked_on='2026-11-14')]
        for index,fields in enumerate(invalid):
            with self.subTest(fields=fields):
                self.db.execute('UPDATE proposals SET patch=? WHERE id=?',(c.dump(fields),pid));self.db.commit()
                before=self.path.read_bytes();target=Path(self.tmp.name)/f'invalid-deadline-{index}.sqlite3'
                with self.assertRaises(ValueError):c.restore(self.path,target)
                self.assertFalse(target.exists());self.assertEqual(self.path.read_bytes(),before)

    def test_accept_rechecks_stored_deadline_sources_and_preserves_state(self):
        self.seed();pid=c.stage(self.db,proposal(**self.deadline()))['proposal_ids'][0]
        self.db.execute('UPDATE proposals SET patch=? WHERE id=?',(c.dump(self.deadline(deadline_source_url='https://example.org/mismatch')),pid));self.db.commit()
        before={table:[tuple(r) for r in self.db.execute('SELECT * FROM '+table)] for table in c.SCHEMA}
        with self.assertRaises(ValueError):c.resolve(self.db,pid,True)
        for table,rows in before.items():self.assertEqual([tuple(r) for r in self.db.execute('SELECT * FROM '+table)],rows)
        c.resolve(self.db,pid,False)  # Invalid pending content can still be explicitly rejected.
        self.assertEqual(c.proposals(self.db)[0]['state'],'rejected')

    def test_restored_deadlines_keep_historical_check_date_compatibility(self):
        self.seed();pid=c.stage(self.db,proposal(**self.deadline()))['proposal_ids'][0]
        target=Path(self.tmp.name)/'historical-deadline.sqlite3'
        with patch('cockpit.today_berlin',return_value=c.date(2000,1,1)):
            c.restore(self.path,target)
            restored=c.connect(target)
            try:
                c.resolve(restored,pid,True)
                self.assertEqual(c.jobs(restored)[0]['research']['deadline_checked_on'],'2026-11-15')
            finally:restored.close()
            checked=c.validate_backup(target);checked.close()
        # Explicitly clearing all four fields remains a valid pending backup.
        self.db.execute('UPDATE proposals SET patch=? WHERE id=?',(c.dump(dict.fromkeys(c.DEADLINE,'')),pid));self.db.commit()
        checked=c.validate_backup(self.path);checked.close()
        c.resolve(self.db,pid,True)
        self.assertTrue(all(c.jobs(self.db)[0]['research'][key]=='' for key in c.DEADLINE))

    def test_deadline_requires_complete_matching_provenance(self):
        self.seed()
        invalid=[{'deadline_on':'2026-11-30'},self.deadline(deadline_note=''),self.deadline(deadline_on='30.11.2026'),self.deadline(deadline_on='2026-02-30'),self.deadline(deadline_source_url='https://example.org/other'),self.deadline(deadline_checked_on='2026-11-14')]
        for fields in invalid:
            with self.assertRaises(ValueError):c.stage(self.db,proposal(**fields))
        self.assertEqual(c.proposals(self.db),[])
    def test_deadline_accept_preserves_personal_and_csv_reimport_preserves_deadline(self):
        self.seed();before=c.jobs(self.db)[0]['personal'];pid=c.stage(self.db,proposal(**self.deadline()))['proposal_ids'][0]
        self.assertNotIn('deadline_on',c.jobs(self.db)[0]['research'])
        c.resolve(self.db,pid,True)
        result=self.seed();self.assertEqual(result['unchanged'],1)
        approved_csv_import(self.db,csv_bytes([row(title='Changed ordinary research')]))
        actual=c.jobs(self.db)[0]
        self.assertEqual(actual['personal'],before)
        for key,value in self.deadline().items():self.assertEqual(actual['research'][key],value)
        exported=c.parse_csv(c.export_csv(self.db));self.assertEqual(len(exported[0]),26)
        self.assertEqual(exported[0]['title'],'Changed ordinary research')
    def test_future_source_checked_date_rejected_against_berlin_day(self):
        self.seed()
        with patch('cockpit.today_berlin',return_value=c.date(2026,11,15)):
            doc=proposal();doc['proposals'][0]['sources'][0]['checked_at']='2099-01-01'
            with self.assertRaisesRegex(ValueError,'Zukunft'):c.stage(self.db,doc)
            doc=proposal(**self.deadline(deadline_checked_on='2026-11-16'));doc['proposals'][0]['sources'][0]['checked_at']='2026-11-16'
            with self.assertRaisesRegex(ValueError,'Zukunft'):c.stage(self.db,doc)
            self.assertEqual(c.proposals(self.db),[])
            c.stage(self.db,proposal(**self.deadline()))
    def test_deadline_clear_is_explicit_and_atomic(self):
        self.seed();pid=c.stage(self.db,proposal(**self.deadline()))['proposal_ids'][0];c.resolve(self.db,pid,True)
        pid=c.stage(self.db,proposal(version=2,**dict.fromkeys(c.DEADLINE,'')))['proposal_ids'][0];c.resolve(self.db,pid,True)
        self.assertTrue(all(c.jobs(self.db)[0]['research'][k]=='' for k in c.DEADLINE))
    def test_deadline_survives_full_backup_restore(self):
        self.seed();pid=c.stage(self.db,proposal(**self.deadline()))['proposal_ids'][0];c.resolve(self.db,pid,True)
        source=Path(self.tmp.name)/'deadline.sqlite3';target=Path(self.tmp.name)/'deadline-restored.sqlite3';c.backup(self.db,source);c.restore(source,target)
        restored=c.connect(target);self.assertEqual(c.jobs(restored),c.jobs(self.db));self.assertEqual(c.proposals(restored),c.proposals(self.db));restored.close()
    def test_export_formula_escaping_roundtrip(self):
        c.import_csv(self.db,csv_bytes([row(notes='=HYPERLINK("bad")',title='+Synthetic')]))
        exported=c.export_csv(self.db)
        self.assertIn(b"'=HYPERLINK",exported)
        self.assertEqual(c.parse_csv(exported)[0]['notes'],'=HYPERLINK("bad")')
    def test_failed_backup_has_no_final_target_and_retry_succeeds(self):
        self.seed();before=self.path.read_bytes();target=Path(self.tmp.name)/'atomic-backup.sqlite3'
        class FailingSource:
            def backup(self,destination):
                destination.execute('CREATE TABLE incomplete(value TEXT)');destination.commit()
                raise OSError('Synthetic interrupted copy')
        with self.assertRaises(OSError):c.backup(FailingSource(),target)
        self.assertFalse(target.exists())
        self.assertFalse(list(target.parent.glob('.backup-*')))
        self.assertEqual(self.path.read_bytes(),before)
        c.backup(self.db,target)
        self.assertEqual(target.stat().st_mode & 0o777,0o600)
        checked=c.validate_backup(target);checked.close()
        self.assertEqual(self.path.read_bytes(),before)

    def test_concurrent_backup_target_is_never_overwritten_or_removed(self):
        self.seed();before=self.path.read_bytes();target=Path(self.tmp.name)/'concurrent-target.sqlite3'
        original=self.db;marker=b'Synthetic separately created file'
        class RacingSource:
            def backup(self,destination):
                original.backup(destination)
                target.write_bytes(marker)
        with self.assertRaises(FileExistsError):c.backup(RacingSource(),target)
        self.assertEqual(target.read_bytes(),marker)
        self.assertFalse(list(target.parent.glob('.backup-*')))
        self.assertEqual(self.path.read_bytes(),before)

    def test_atomic_publication_failure_aborts_backup_and_restore_without_target(self):
        self.seed();source=Path(self.tmp.name)/'valid-source.sqlite3';c.backup(self.db,source)
        before=source.read_bytes();target=Path(self.tmp.name)/'unsupported-target.sqlite3'
        with patch('cockpit.os.link',side_effect=OSError('Synthetic unsupported filesystem')):
            with self.assertRaises(OSError):c.backup(self.db,target)
            self.assertFalse(target.exists())
            with self.assertRaises(OSError):c.restore(source,target)
            self.assertFalse(target.exists())
        self.assertEqual(source.read_bytes(),before)
        self.assertFalse(list(target.parent.glob('.backup-*')))

    def test_backup_restore_full_state_no_overwrite(self):
        self.seed();c.stage(self.db,proposal());p=c.jobs(self.db)[0]['personal'];p['notes']='Private edit';c.save_personal(self.db,'SYN001',p,1)
        source=Path(self.tmp.name)/'backup.sqlite3';target=Path(self.tmp.name)/'restored.sqlite3'
        c.backup(self.db,source);c.restore(source,target)
        restored=sqlite3.connect(target)
        for table in c.SCHEMA:
            self.assertEqual([tuple(r) for r in self.db.execute('SELECT * FROM '+table)],restored.execute('SELECT * FROM '+table).fetchall())
        restored.close()
        with self.assertRaises(FileExistsError):c.restore(source,target)
        with self.assertRaises(FileExistsError):c.backup(self.db,source)
    def test_restore_rejects_other_schema(self):
        other=Path(self.tmp.name)/'bad.sqlite3';d=sqlite3.connect(other);d.execute('CREATE TABLE mystery(id)');d.commit();d.close()
        target=Path(self.tmp.name)/'target.sqlite3'
        with self.assertRaises(ValueError):c.restore(other,target)
        self.assertFalse(target.exists())

if __name__=='__main__':unittest.main()
