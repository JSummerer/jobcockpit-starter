"""HTTP integration on synthetic data; no writes to the user's database."""
import json
import base64
import sqlite3
import socket
import io
from http.client import HTTPResponse
from types import SimpleNamespace
from unittest.mock import Mock, patch
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request
import urllib.error
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import cockpit as c
from test_cockpit import row,csv_bytes,proposal

def free_test_port():
    with socket.socket() as listener:
        listener.bind(('127.0.0.1',0))
        return listener.getsockname()[1]

def wait_for_test_server(process, base, database):
    # A port race must fail closed, never attach write tests to another instance.
    for _ in range(60):
        if process.poll() is not None:
            raise RuntimeError('Own test server exited before readiness')
        try:
            with urllib.request.urlopen(base+'/api/state',timeout=1) as response:
                state=json.load(response)
        except (OSError,urllib.error.URLError):
            time.sleep(.05)
            continue
        if process.poll() is not None or state.get('active_database',{}).get('path') != str(Path(database).resolve()):
            raise RuntimeError('Test server identity does not match isolated database; no writes allowed')
        return state
    raise RuntimeError('Own test server did not become ready')

class TestServerGuards(unittest.TestCase):
    def test_container_redirect_is_limited_to_localhost_landing_get(self):
        port = 18766
        numeric = f'127.0.0.1:{port}'
        alias = f'localhost:{port}'

        def request(method, target, host, *, container=True, extra=''):
            raw = f'{method} {target} HTTP/1.1\r\nHost: {host}\r\n{extra}\r\n'.encode()
            response = io.BytesIO()
            connection = Mock()
            connection.makefile.return_value = io.BytesIO(raw)
            connection.sendall.side_effect = response.write
            server = SimpleNamespace(expected_host=numeric, server_port=port,
                                     container_listener=container, token='synthetic-token')
            with patch('sys.stderr', io.StringIO()):
                c.Handler(connection, ('127.0.0.1', 12345), server)
            response.seek(0)
            incoming = Mock()
            incoming.makefile.return_value = response
            parsed = HTTPResponse(incoming)
            parsed.begin()
            return parsed

        with request('GET', '/', alias, extra='X-Forwarded-Host: unrelated.example\r\n') as result:
            self.assertEqual(result.status, 302)
            self.assertEqual(result.getheader('Location'), f'http://{numeric}/')
            self.assertEqual(result.getheader('Cache-Control'), 'no-store')
            self.assertEqual(result.getheader('Referrer-Policy'), 'no-referrer')
            self.assertEqual(result.read(), b'')

        for container in (False, True):
            with self.subTest(container=container), request('GET', '/', numeric, container=container) as result:
                self.assertEqual(result.status, 200)
                self.assertIn(b'Jobcockpit', result.read())
                self.assertIsNone(result.getheader('Location'))

        cases = (
            ('GET', '/', alias, {'container': False}),
            ('GET', '/', f'unrelated.example:{port}', {}),
            ('GET', '/', f'localhost:{port + 1}', {}),
            ('GET', '/', alias, {'extra': f'Host: {numeric}\r\n'}),
            ('GET', '/?private=synthetic', alias, {}),
            ('GET', '//', alias, {}),
            ('GET', f'http://{alias}/', alias, {}),
            ('GET', '/api/state', alias, {}),
            ('GET', '/api/backup', alias, {}),
            ('GET', '/app.js', alias, {}),
            ('POST', '/', alias, {}),
            ('POST', '/api/snippets', alias,
             {'extra': f'Origin: http://{numeric}\r\nX-Cockpit-Token: synthetic-token\r\n'}),
        )
        for method, target, host, options in cases:
            with self.subTest(method=method, target=target, host=host, options=options):
                with request(method, target, host, **options) as result:
                    self.assertEqual(result.status, 403)
                    self.assertIsNone(result.getheader('Location'))

    def test_idle_timeout_logs_without_request_attributes_or_private_query(self):
        handler=c.Handler.__new__(c.Handler)
        handler.rfile=Mock();handler.rfile.readline.side_effect=TimeoutError('synthetic timeout')
        handler.close_connection=False
        log=io.StringIO()
        with patch('sys.stderr',log):
            handler.handle_one_request()
            self.assertTrue(handler.close_connection)
            handler.command='GET'
            handler.log_message('SECRET formatting argument %s','SECRET')
            handler.path='/api/state?token=PRIVATE'
            handler.log_message('ignored')
        self.assertEqual(log.getvalue(),'- -\nGET -\nGET /api/state\n')


    def test_exited_process_is_rejected_before_readiness_probe(self):
        process=Mock();process.poll.return_value=1
        with patch('urllib.request.urlopen') as request:
            with self.assertRaises(RuntimeError):wait_for_test_server(process,'http://127.0.0.1:1','/synthetic/expected.sqlite3')
            request.assert_not_called()

    def test_wrong_or_missing_database_identity_never_accepts_other_server(self):
        process=Mock();process.poll.return_value=None
        for state in ({},{'active_database':{'path':'/synthetic/other.sqlite3'}}):
            with self.subTest(state=state),patch('urllib.request.urlopen',return_value=io.BytesIO(json.dumps(state).encode())):
                with self.assertRaises(RuntimeError):wait_for_test_server(process,'http://127.0.0.1:1','/synthetic/expected.sqlite3')

class HTTPTests(unittest.TestCase):
    def test_single_job_handoff_is_research_only(self):
        with urllib.request.urlopen(self.base+'/api/research-context?id=SYN001') as response:
            self.assertIn('recherche-SYN001.json',response.headers['Content-Disposition'])
            context = json.load(response)
        self.assertEqual(context['selection']['requested_ids'],['SYN001'])
        job, = context['jobs']
        self.assertRegex(job['base_fingerprint'],r'^[a-f0-9]{64}$')
        self.assertEqual(set(job),{'id','research_version','base_fingerprint','research'})
        self.assertFalse(set(job['research']) & {*c.PERSONAL,'fit','match_url','metadata_url','sources_url'})
        for query in ('','?id=','?id=UNKNOWN','?id=SYN001&id=SYN002','?id=../','?all=1'):
            with self.subTest(query=query), self.assertRaises(urllib.error.HTTPError) as error:
                urllib.request.urlopen(self.base+'/api/research-context'+query)
            self.assertEqual(error.exception.code,400)

    @classmethod
    def setUpClass(cls):
        cls.tmp=tempfile.TemporaryDirectory(); cls.path=Path(cls.tmp.name)/'http.sqlite3'
        db=c.connect(cls.path);c.init(db);c.import_csv(db,csv_bytes([row()]));db.close()
        cls.port=free_test_port();cls.base=f'http://127.0.0.1:{cls.port}'
        cls.process=subprocess.Popen([sys.executable,str(c.ROOT/'cockpit.py'),'--db',str(cls.path),'serve','--port',str(cls.port)],stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        try:cls.state=wait_for_test_server(cls.process,cls.base,cls.path)
        except Exception:
            if cls.process.poll() is None:cls.process.terminate()
            cls.process.communicate(timeout=5);cls.tmp.cleanup()
            raise
    @classmethod
    def tearDownClass(cls):
        cls.process.terminate();cls.process.communicate(timeout=5);cls.tmp.cleanup()
    def request(self,path,body=None,headers=None):
        hdr={'Content-Type':'application/json','Origin':self.base,'X-Cockpit-Token':self.state['csrf']}
        if headers:hdr.update(headers)
        req=urllib.request.Request(self.base+path,data=None if body is None else json.dumps(body).encode(),headers=hdr)
        return urllib.request.urlopen(req,timeout=3)
    def test_idle_browser_connection_does_not_block_http(self):
        # A partial request reproduces a browser connection that sends no full headers.
        with socket.create_connection(('127.0.0.1',self.port),timeout=c.Handler.timeout+3) as idle:
            idle.sendall(b'GET ')
            with urllib.request.urlopen(self.base+'/api/state',timeout=c.Handler.timeout+3) as response:
                self.assertEqual(json.load(response)['active_database']['path'],str(self.path.resolve()))
            self.assertEqual(idle.recv(1),b'')

    def test_manual_research_correction_http_preserves_personal_and_rejects_stale_version(self):
        fields={'employer':'Synthetic correction HTTP','title':'Synthetic typo','url':'https://example.org/correction-http','location':'','employment':'','priority':'Top','notes':'Protected synthetic HTTP note','next_step':''}
        with self.request('/api/manual',{'fields':fields}) as r:rid=json.load(r)['id']
        with self.request('/api/state') as r:before=next(j for j in json.load(r)['jobs'] if j['id']==rid)
        self.assertEqual(before['catalog'], dict.fromkeys(('location', 'employment', 'schedule', 'contract', 'work_model'), ['Unklar']))
        body={'id':rid,'version':before['research_version'],'patch':{'title':'Synthetic corrected HTTP','location':'Frankfurt oder Hamburg','employment':'Teilzeit / befristet', 'work_model':'Hybrid nach Einarbeitung'},'reason':'Synthetic typo correction'}
        with self.request('/api/correct-research',body) as r:result=json.load(r)
        self.assertTrue(result['changed']);self.assertEqual(result['id'],rid)
        with self.request('/api/state') as r:after=next(j for j in json.load(r)['jobs'] if j['id']==rid)
        self.assertEqual(after['personal'],before['personal']);self.assertEqual(after['personal_version'],before['personal_version'])
        self.assertEqual(after['research']['title'],'Synthetic corrected HTTP')
        self.assertEqual(after['research']['location'],'Frankfurt oder Hamburg')
        self.assertEqual(after['research']['employment'],'Teilzeit / befristet')
        self.assertEqual(after['catalog'], {'location':['Frankfurt am Main', 'Hamburg'], 'employment':['Unklar'],
                         'schedule':['Teilzeit'], 'contract':['Befristet'], 'work_model':['Hybrid']})
        with self.request(f'/api/research-context?id={rid}') as r:exported,=json.load(r)['jobs']
        self.assertNotIn('catalog', exported)
        self.assertEqual(exported['research']['location'], after['research']['location'])
        with self.assertRaises(urllib.error.HTTPError) as err:self.request('/api/correct-research',body)
        self.assertEqual(err.exception.code,400)
        with self.assertRaises(urllib.error.HTTPError) as err:self.request('/api/correct-research',{**body,'version':result['version']},{'X-Cockpit-Token':'wrong'})
        self.assertEqual(err.exception.code,403)

    def test_manual_review_http_roundtrip(self):
        fields={'employer':'Synthetic review HTTP','title':'Synthetic review role','url':'https://example.org/review-http','location':'','employment':'','priority':'','notes':'Protected review note','next_step':''}
        with self.request('/api/manual',{'fields':fields}) as r:rid=json.load(r)['id']
        deadline={'deadline_on':'2026-12-01','deadline_source_url':'https://example.org/deadline-http','deadline_checked_on':'2026-11-01','deadline_note':'Synthetic deadline evidence'}
        body={'id':rid,'version':1,'patch':dict(deadline,work_model='Hybrid',salary='Published range'),'reason':'Checked conditions and deadline only','review':{'url':'https://example.org/review-http','checked_on':'2026-11-01'}}
        with self.request('/api/correct-research',body) as r:self.assertEqual(json.load(r)['version'],2)
        with self.request('/api/state') as r:job=next(j for j in json.load(r)['jobs'] if j['id']==rid)
        self.assertEqual(job['research']['checked_on'],'2026-11-01')
        self.assertEqual(job['research']['work_model'],'Hybrid')
        self.assertIn('https://example.org/review-http',job['research']['evidence'])
        self.assertEqual(job['personal']['notes'],'Protected review note')
        self.assertEqual(job['personal_version'],1)
        with self.assertRaises(urllib.error.HTTPError):self.request('/api/correct-research',body)
        with self.request('/api/correct-research',{**body,'version':2,'patch':dict.fromkeys(c.DEADLINE,''),'review':None,'reason':'Deadline removed'}) as r:self.assertEqual(json.load(r)['version'],3)
        with self.request('/api/state') as r:job=next(j for j in json.load(r)['jobs'] if j['id']==rid)
        self.assertEqual(job['research']['deadline_on'],'')
        self.assertEqual(job['research']['checked_on'],'')
        self.assertIn('https://example.org/deadline-http',job['research']['evidence'])

    def test_assets_and_security_headers(self):
        for path, (filename, mime) in c.STATIC_FILES.items():
            with self.subTest(path=path), self.request(path) as r:
                self.assertEqual(r.status,200)
                self.assertIn("frame-ancestors 'none'",r.headers['Content-Security-Policy'])
                self.assertEqual(r.headers['Cache-Control'],'no-store')
                self.assertEqual(r.headers['Content-Type'],mime)
                self.assertEqual(r.read(),(c.ROOT/filename).read_bytes())
        for path in ['/cockpit.py','/job_fields.py','/../cockpit.py','/data/cockpit.sqlite3']:
            with self.assertRaises(urllib.error.HTTPError) as cm:self.request(path)
            self.assertEqual(cm.exception.code,404)
    def test_calendar_read_is_uncached_and_returns_only_berlin_day(self):
        with self.request('/api/backup') as response:snapshot=response.read()
        before=c.today_berlin().isoformat()
        with self.request('/api/calendar') as response:
            self.assertEqual(response.headers['Cache-Control'],'no-store')
            calendar=json.load(response)
        self.assertEqual(set(calendar),{'calendar_today','calendar_timezone'})
        self.assertEqual(calendar['calendar_timezone'],'Europe/Berlin')
        self.assertIn(calendar['calendar_today'],{before,c.today_berlin().isoformat()})
        with self.request('/api/backup') as response:self.assertEqual(response.read(),snapshot)

    def test_state_identifies_active_database_and_application_build_without_writes(self):
        with self.request('/api/backup') as response:before=response.read()
        with self.request('/api/state') as response:state=json.load(response)
        self.assertEqual(state['active_database'],{'name':self.path.name,'path':str(self.path.resolve())})
        self.assertEqual(state['application_build'], c.application_build(c.ROOT))
        with self.request('/api/backup') as response:self.assertEqual(response.read(),before)
    def test_reject_cross_origin_host_and_missing_token(self):
        for headers in [{'Origin':'https://example.org'},{'X-Cockpit-Token':''},{'Host':'evil.example'}]:
            with self.assertRaises(urllib.error.HTTPError) as cm:self.request('/api/proposals',proposal(),headers)
            self.assertEqual(cm.exception.code,403)
    def test_port_mapping_aliases_do_not_bypass_exact_authority(self):
        # Container readiness: a different published port/alias is NOT silently trusted.
        with self.request('/api/backup') as response:before=response.read()
        wrong_port=1024 if self.port!=1024 else 1025
        for host in (f'127.0.0.1:{wrong_port}',f'localhost:{self.port}',f'cockpit:{self.port}'):
            for body in (None,proposal()):
                with self.subTest(host=host,write=body is not None):
                    with self.assertRaises(urllib.error.HTTPError) as error:
                        self.request('/api/state' if body is None else '/api/proposals',body,{'Host':host})
                    self.assertEqual(error.exception.code,403)
                    self.assertNotIn('csrf',json.load(error.exception))
        with self.request('/api/backup') as response:self.assertEqual(response.read(),before)

    def test_forwarding_headers_cannot_replace_host_origin_or_token(self):
        with self.request('/api/backup') as response:before=response.read()
        forwarded={'Forwarded':f'for=127.0.0.1;host="127.0.0.1:{self.port}";proto=http',
                   'X-Forwarded-Host':f'127.0.0.1:{self.port}',
                   'X-Forwarded-Proto':'http','X-Forwarded-For':'127.0.0.1'}
        for bad in ({'Host':'external.example'},{'Origin':'http://external.example'}, {'X-Cockpit-Token':''}):
            with self.subTest(bad=bad):
                with self.assertRaises(urllib.error.HTTPError) as error:
                    self.request('/api/proposals',proposal(),{**forwarded,**bad})
                self.assertEqual(error.exception.code,403)
        with self.request('/api/backup') as response:self.assertEqual(response.read(),before)

    def test_invalid_source_controlled_400(self):
        document=proposal();document['proposals'][0]['sources'][0]['url']=42
        with self.assertRaises(urllib.error.HTTPError) as cm:self.request('/api/proposals',document)
        self.assertEqual(cm.exception.code,400)
    def test_manual_endpoint_and_duplicate_warning(self):
        fields={'employer':'HTTP manual','title':'HTTP role','url':'https://example.org/http-manual','location':'','employment':'','priority':'','notes':'Synthetic only','next_step':''}
        with self.request('/api/manual',{'fields':fields}) as r:rid=json.load(r)['id']
        with self.assertRaises(urllib.error.HTTPError) as cm:self.request('/api/manual',{'fields':fields})
        self.assertEqual(cm.exception.code,409);warning=json.load(cm.exception);self.assertEqual(warning['duplicates'][0]['id'],rid)
        with self.request('/api/manual',{'fields':fields,'confirmed_duplicates':[rid]}) as r:self.assertNotEqual(json.load(r)['id'],rid)
    def test_proposal_duplicate_http_warning_and_reject(self):
        doc=proposal('HTTP-AGENT-DUP',0,employer='Synthetic Example',title='Synthetic Coordinator',url='https://example.org/job',evidence='Synthetic only')
        with self.request('/api/proposals',doc) as r:pid=json.load(r)['proposal_ids'][0]
        with self.assertRaises(urllib.error.HTTPError) as cm:self.request('/api/resolve',{'id':pid,'accept':True})
        self.assertEqual(cm.exception.code,409)
        self.assertEqual(json.load(cm.exception)['duplicates'][0]['id'],'SYN001')
        with self.request('/api/resolve',{'id':pid,'accept':False}) as r:self.assertEqual(json.load(r)['state'],'rejected')
        with self.request('/api/state') as r:self.assertNotIn('HTTP-AGENT-DUP',[j['id'] for j in json.load(r)['jobs']])
    def test_restore_bad_json_controlled_400(self):
        with self.request('/api/backup') as r:before=r.read()
        broken=Path(self.tmp.name)/'bad-json.sqlite3';broken.write_bytes(before)
        db=sqlite3.connect(broken);db.execute("UPDATE personal SET payload='[]'");db.commit();db.close()
        with self.assertRaises(urllib.error.HTTPError) as cm:self.request('/api/restore-copy',{'sqlite_base64':base64.b64encode(broken.read_bytes()).decode()})
        self.assertEqual(cm.exception.code,400);self.assertIn('Nutzdaten',json.load(cm.exception)['error'])
        with self.request('/api/backup') as r:self.assertEqual(r.read(),before)
    def test_restore_schema_error_does_not_disclose_contents(self):
        with self.request('/api/backup') as r:before=r.read()
        broken=Path(self.tmp.name)/'bad-schema.sqlite3';broken.write_bytes(before)
        marker='SYNTHETIC_PRIVATE_SCHEMA_MARKER'
        db=sqlite3.connect(broken);db.execute('PRAGMA writable_schema=ON')
        db.execute("UPDATE sqlite_master SET name=?,sql='invalid SQL' WHERE name='jobs'",(marker,));db.commit();db.close()
        copies=set(Path(self.tmp.name).glob('restored-*'))
        with self.assertRaises(urllib.error.HTTPError) as cm:self.request('/api/restore-copy',{'sqlite_base64':base64.b64encode(broken.read_bytes()).decode()})
        self.assertEqual(cm.exception.code,400);error=json.load(cm.exception)['error']
        self.assertNotIn(marker,error);self.assertIn('Keine Kopie',error)
        self.assertEqual(set(Path(self.tmp.name).glob('restored-*')),copies)
        self.assertFalse(list(Path(self.tmp.name).glob('.restore-check-*')))
        with self.request('/api/backup') as r:self.assertEqual(r.read(),before)

    def test_restore_incomplete_pending_deadline_is_rejected_without_copy(self):
        with self.request('/api/backup') as response:before=response.read()
        invalid_path=Path(self.tmp.name)/'synthetic-invalid-deadline.sqlite3'
        invalid=c.connect(invalid_path);c.init(invalid);c.import_csv(invalid,csv_bytes([row()]))
        pid=c.stage(invalid,proposal())['proposal_ids'][0]
        invalid.execute('UPDATE proposals SET patch=? WHERE id=?',(c.dump({'deadline_on':'2026-11-30'}),pid));invalid.commit()
        raw=invalid.serialize();invalid.close();copies=set(Path(self.tmp.name).glob('restored-*'))
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.request('/api/restore-copy',{'sqlite_base64':base64.b64encode(raw).decode()})
        self.assertEqual(error.exception.code,400)
        self.assertEqual(set(Path(self.tmp.name).glob('restored-*')),copies)
        self.assertFalse(list(Path(self.tmp.name).glob('.restore-check-*')))
        with self.request('/api/backup') as response:self.assertEqual(response.read(),before)

    def test_restore_copy_http_roundtrip(self):
        with self.request('/api/backup') as r:raw=r.read()
        with self.request('/api/restore-copy',{'sqlite_base64':base64.b64encode(raw).decode()}) as r:result=json.load(r)
        self.assertTrue(result['active_unchanged']);self.assertTrue(Path(result['path']).is_file())
        with self.request('/api/backup') as r:self.assertEqual(r.read(),raw)
        restored=c.validate_backup(result['path']);restored.close()
        with self.assertRaises(urllib.error.HTTPError) as cm:self.request('/api/restore-copy',{'sqlite_base64':'bad'})
        self.assertEqual(cm.exception.code,400)
        with self.assertRaises(urllib.error.HTTPError) as cm:self.request('/api/restore-copy',{'sqlite_base64':base64.b64encode(raw).decode()},{'Origin':'https://example.org'})
        self.assertEqual(cm.exception.code,403)
    def test_example_download_is_synthetic_read_only_and_importable(self):
        with self.request('/api/backup') as r:before=r.read()
        with self.request('/proposal.example.json') as r:
            self.assertIn('attachment',r.headers['Content-Disposition'])
            document=json.load(r)
        self.assertEqual(document,json.loads((c.ROOT/'proposal.example.json').read_text()))
        with self.request('/proposal.example.csv') as r:
            self.assertEqual(r.headers['Content-Disposition'],'attachment; filename="proposal.example.csv"')
            self.assertEqual(r.headers['Content-Type'],'text/csv; charset=utf-8')
            csv_example = r.read()
        self.assertEqual(csv_example,(c.ROOT/'static/proposal.example.csv').read_bytes())
        with self.request('/api/backup') as r:self.assertEqual(r.read(),before)
        db=c.connect(Path(self.tmp.name)/'empty-example-test.sqlite3');c.init(db)
        try:
            self.assertEqual(c.jobs(db),[])
            preview = c.intake_preview(db,{'format':'csv','text':csv_example.decode('utf-8')})
            self.assertTrue(preview['ready_to_stage'])
            self.assertEqual([row['id'] for row in preview['rows']],['DEMO-RECH-01'])
            self.assertEqual(c.proposals(db),[])
            pid=c.stage(db,document)['proposal_ids'][0]
            self.assertEqual(c.jobs(db),[])
            self.assertEqual(c.proposals(db)[0]['state'],'pending')
            c.resolve(db,pid,False);self.assertEqual(c.jobs(db),[])
        finally:db.close()

    def test_example_file_errors_have_fixed_response_and_preserve_data(self):
        # Redirect only a separate subprocess's asset root. Never modify the real fixture.
        with tempfile.TemporaryDirectory(prefix='SYNTHETIC_PRIVATE_PATH_') as folder:
            root=Path(folder); example=root/'proposal.example.json'
            database=root/'test.sqlite3';db=c.connect(database);c.init(db);db.close()
            bootstrap="import cockpit as c; from pathlib import Path; import sys; c.ROOT=Path(sys.argv.pop(1)); c.main()"
            port=free_test_port()
            process=subprocess.Popen([sys.executable,'-c',bootstrap,str(root),'--db',str(database),'serve','--port',str(port)],cwd=c.ROOT,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
            base=f'http://127.0.0.1:{port}'
            try:
                state = wait_for_test_server(process,base,database)
                self.assertNotIn('application_build', state)
                with urllib.request.urlopen(base+'/api/backup',timeout=1) as r:before=r.read()
                for case,raw in [('missing',None),('malformed',b'{"SYNTHETIC_PRIVATE_CONTENT":'),('encoding',b'\xffSYNTHETIC_PRIVATE_CONTENT')]:
                    with self.subTest(case=case):
                        if raw is not None:example.write_bytes(raw)
                        with self.assertRaises(urllib.error.HTTPError) as cm:
                            urllib.request.urlopen(base+'/proposal.example.json',timeout=3)
                        response=cm.exception
                        self.assertEqual(response.code,503)
                        self.assertEqual(response.headers['Cache-Control'],'no-store')
                        self.assertIsNone(response.headers.get('Content-Disposition'))
                        self.assertEqual(json.load(response),{'error':'Die Beispielvorlage ist derzeit nicht verfügbar. Bitte die lokale Installation prüfen.'})
                        with urllib.request.urlopen(base+'/api/backup',timeout=3) as r:self.assertEqual(r.read(),before)
                # A corrected installation recovers without restarting or touching data.
                example.write_text('{"synthetic":true}',encoding='utf-8')
                with urllib.request.urlopen(base+'/proposal.example.json',timeout=3) as r:
                    self.assertEqual(r.status,200);self.assertEqual(json.load(r),{'synthetic':True})
                with urllib.request.urlopen(base+'/api/backup',timeout=3) as r:self.assertEqual(r.read(),before)
            finally:
                process.terminate();_,errors=process.communicate(timeout=5)
            self.assertNotIn(b'Traceback',errors)
            self.assertNotIn(b'SYNTHETIC_PRIVATE_',errors)

    def test_selection_route_rejects_stray_fields_and_stale_versions(self):
        fields = {'employer': 'Selection fixture', 'title': 'HTTP test', 'url': '', 'location': '',
                  'employment': '', 'priority': '', 'notes': 'keep this', 'next_step': '',
                  'work_model': 'Hybrid nach Einarbeitung'}
        with self.request('/api/manual', {'fields': fields}) as response:
            rid = json.load(response)['id']

        def read_job():
            with self.request('/api/state') as response:
                return next(job for job in json.load(response)['jobs'] if job['id'] == rid)

        initial = read_job()
        body = {'id': rid, 'version': 1, 'decision': 'pass'}
        for bad in ({**body, 'notes': 'overwrite'}, {**body, 'decision': 'never'},
                    {**body, 'decision': []}, {**body, 'version': True}, {'id': rid}, []):
            with self.subTest(bad=bad), self.assertRaises(urllib.error.HTTPError) as rejected:
                self.request('/api/selection', bad)
            with rejected.exception as response:
                self.assertEqual(response.code, 400)
        self.assertEqual(read_job(), initial)
        for version, decision in enumerate(('pass', 'saved', 'undecided'), start=1):
            with self.request('/api/selection', {**body, 'version': version, 'decision': decision}) as response:
                self.assertEqual(json.load(response), {'id': rid, 'version': version + 1, 'decision': decision})
            current = read_job()
            self.assertEqual(current['selection'], decision)
            self.assertEqual(current['favorite'], decision == 'saved')
            self.assertEqual(current['personal'], initial['personal'])
            self.assertEqual(current['research'], initial['research'])
            stale_editor = {'id': rid, 'version': version, 'personal': initial['personal']}
            for path, stale in (('/api/selection', body), ('/api/personal', stale_editor)):
                with self.assertRaises(urllib.error.HTTPError) as conflict:
                    self.request(path, stale)
                with conflict.exception as response:
                    self.assertEqual(response.code, 409)
            self.assertEqual(read_job(), current)

    def test_personal_favorite_http_roundtrip(self):
        fields={'employer':'Synthetic stars','title':'Synthetic only','url':'','location':'','employment':'','priority':'Keep priority','notes':'Keep note','next_step':''}
        with self.request('/api/manual',{'fields':fields}) as r:rid=json.load(r)['id']
        with self.request('/api/state') as r:j=next(j for j in json.load(r)['jobs'] if j['id']==rid)
        for favorite,version in [(True,1),(False,2)]:
            with self.request('/api/personal',{'id':rid,'personal':j['personal'],'version':version,'favorite':favorite,'cover_letter_draft':'Synthetic draft'}) as r:self.assertEqual(json.load(r)['version'],version+1)
            with self.request('/api/state') as r:current=next(j for j in json.load(r)['jobs'] if j['id']==rid)
            self.assertEqual(current['favorite'],favorite);self.assertEqual(current['personal'],j['personal']);self.assertEqual(current['cover_letter_draft'],'Synthetic draft')
        with self.assertRaises(urllib.error.HTTPError) as cm:self.request('/api/personal',{'id':rid,'personal':j['personal'],'version':3,'favorite':'yes'})
        self.assertEqual(cm.exception.code,400)

    def test_snippet_http_save_conflict_and_state(self):
        doc={'id':None,'version':0,'title':'HTTP synthetic block','body':'Synthetic reusable text'}
        with self.request('/api/snippets',doc) as r:created=json.load(r)
        with self.request('/api/snippets',{**created,'body':'Edited synthetic text'}) as r:self.assertEqual(json.load(r)['version'],2)
        with self.assertRaises(urllib.error.HTTPError) as cm:self.request('/api/snippets',created)
        self.assertEqual(cm.exception.code,400)
        with self.request('/api/state') as r:state=json.load(r)
        item=next(s for s in state['snippets'] if s['id']==created['id']);self.assertEqual(item['body'],'Edited synthetic text')
        self.assertNotIn('Synthetic reusable text',state['jobs'][0]['cover_letter_draft'])

    def test_write_state_backup_and_export(self):
        p={**self.state['jobs'][0]['personal'],'notes':'Synthetic HTTP edit'}
        with self.request('/api/personal',{'id':'SYN001','personal':p,'version':1,'cover_letter_draft':'HTTP protected draft'}) as r:self.assertEqual(json.load(r)['version'],2)
        with self.request('/api/proposals',proposal()) as r:pid=json.load(r)['proposal_ids'][0]
        with self.request('/api/resolve',{'id':pid,'accept':True}) as r:self.assertEqual(json.load(r)['state'],'accepted')
        with self.request('/api/state') as r:updated=json.load(r)
        self.assertEqual(next(j for j in updated['jobs'] if j['id']=='SYN001')['personal']['notes'],'Synthetic HTTP edit')
        self.assertEqual(next(j for j in updated['jobs'] if j['id']=='SYN001')['cover_letter_draft'],'HTTP protected draft')
        self.assertEqual(updated['calendar_timezone'],'Europe/Berlin')
        self.assertRegex(updated['calendar_today'],r'^\d{4}-\d{2}-\d{2}$')
        with self.request('/api/export.csv') as r:self.assertEqual(next(j for j in c.parse_csv(r.read()) if j['id']=='SYN001')['title'],'Updated synthetic title')
        with self.request('/api/backup') as r:raw=r.read()
        backup=Path(self.tmp.name)/'download.sqlite3';backup.write_bytes(raw)
        restored=Path(self.tmp.name)/'restored.sqlite3';c.restore(backup,restored)
        db=c.connect(restored);self.assertEqual(next(j for j in c.jobs(db) if j['id']=='SYN001')['personal']['notes'],'Synthetic HTTP edit');self.assertEqual(c.proposals(db)[0]['state'],'accepted');db.close()

if __name__=='__main__':unittest.main()
