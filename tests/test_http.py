"""HTTP integration on synthetic data; no writes to the user's database."""
import json
import base64
import errno
import sqlite3
import socket
import io
import threading
from http.client import HTTPResponse
from http.server import BaseHTTPRequestHandler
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
            handler.log_request(200)
            handler.path='/api/personal-note'
            handler.log_request(404)
            handler.command='PRIVATE'
            handler.log_request(501)
        self.assertEqual(log.getvalue().splitlines(), [
            'HTTP-Anfrage unterbrochen.', 'HTTP-Anfrage unterbrochen.', 'GET 200', 'GET 404', '- 501'])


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
    def open_test_url(self, url, *, timeout=3):
        # HTTPError is also a response. Allow assertions to read the error
        # body and close the stream even if an assertion fails midway.
        try:
            response = urllib.request.urlopen(url, timeout=timeout)
        except urllib.error.HTTPError as error:
            self.addCleanup(error.close)
            raise
        self.addCleanup(response.close)
        return response

    def test_single_job_handoff_is_research_only(self):
        with self.request('/api/research-context?id=SYN001') as response:
            self.assertIn('recherche-SYN001.json',response.headers['Content-Disposition'])
            context = json.load(response)
        self.assertEqual(context['selection']['requested_ids'],['SYN001'])
        job, = context['jobs']
        self.assertRegex(job['base_fingerprint'],r'^[a-f0-9]{64}$')
        self.assertEqual(set(job),{'id','research_version','base_fingerprint','research'})
        self.assertFalse(set(job['research']) & {*c.PERSONAL,'fit','match_url','metadata_url','sources_url'})
        for query in ('','?id=','?id=UNKNOWN','?id=SYN001&id=SYN002','?id=../','?all=1'):
            with self.subTest(query=query), self.assertRaises(urllib.error.HTTPError) as error:
                self.request('/api/research-context'+query)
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
        return self.open_test_url(req)
    def test_incomplete_live_join_cannot_turn_into_a_successful_empty_read(self):
        with sqlite3.connect(self.path) as db:
            stored = db.execute("SELECT * FROM personal WHERE job_id='SYN001'").fetchone()
            self.assertIsNotNone(stored)
            db.execute("DELETE FROM personal WHERE job_id='SYN001'")
        try:
            for path in ('/api/state', '/api/export.csv'):
                with self.subTest(path=path):
                    with self.assertRaises(urllib.error.HTTPError) as failure:
                        self.request(path)
                    with failure.exception as response:
                        self.assertEqual(response.code, 503)
                        self.assertNotIn('Content-Disposition', response.headers)
                        detail = json.load(response)['error']
                        self.assertIn('unvollständig', detail)
                        self.assertNotIn('SYN001', detail)
        finally:
            with db:
                placeholders = ','.join('?' for _ in stored)
                db.execute('INSERT INTO personal VALUES (' + placeholders + ')', stored)
            db.close()
        with self.request('/api/state') as response:
            self.assertIn('SYN001', {job['id'] for job in json.load(response)['jobs']})

    def test_downloads_check_browser_session_without_putting_tokens_in_urls(self):
        for route in ('/api/backup', '/api/export.csv', '/api/research-context?id=SYN001'):
            with self.subTest(route=route):
                with self.request(route,headers={'Sec-Fetch-Mode':'cors'}) as response:
                    self.assertEqual(response.getheader('X-Cockpit-Download'), 'session-checked')
                    self.assertNotIn(self.state['csrf'], str(response.headers))
                    self.assertTrue(response.read())
                for headers in ({}, {'X-Cockpit-Token':'different'}, {'X-Cockpit-Token':'ü'}, {'Sec-Fetch-Mode':'navigate'}):
                    request = urllib.request.Request(self.base+route, headers=headers)
                    with self.assertRaises(urllib.error.HTTPError) as error:
                        self.open_test_url(request)
                    self.assertEqual(error.exception.code, 403)
                    self.assertIsNone(error.exception.headers.get('Content-Disposition'))
                    self.assertEqual(set(json.load(error.exception)), {'error'})

    def test_private_api_rejects_foreign_browser_origins_even_with_a_token(self):
        for route in ('/api/state', '/api/calendar', '/api/backup', '/api/research-context?id=SYN001'):
            with self.request(route, headers={'Sec-Fetch-Site': 'same-origin'}) as response:
                self.assertEqual(response.status, 200)
                self.assertEqual(response.headers['Cross-Origin-Resource-Policy'], 'same-origin')
            for headers in ({'Sec-Fetch-Site': 'cross-site'}, {'Sec-Fetch-Site': 'same-site'},
                            {'Sec-Fetch-Site': 'none'}, {'Origin': 'http://127.0.0.1:1'}, {'Origin': 'null'}):
                with self.subTest(route=route, headers=headers), self.assertRaises(urllib.error.HTTPError) as error:
                    self.request(route, headers=headers)
                self.assertEqual(error.exception.code, 403)
                self.assertEqual(set(json.load(error.exception)), {'error'})
                self.assertNotIn('Content-Disposition', error.exception.headers)

    def test_spare_browser_connections_cost_no_time(self):
        # Browsers open connections in advance and use them later or never.
        address = ('127.0.0.1', self.port)
        with (socket.create_connection(address, timeout=c.Handler.timeout + 3) as spare,
              socket.create_connection(address, timeout=c.Handler.timeout + 3) as unused):
            for _ in range(3):
                started = time.monotonic()
                with urllib.request.urlopen(self.base + '/api/state', timeout=c.Handler.timeout + 3) as response:
                    self.assertEqual(response.status, 200)
                self.assertLess(time.monotonic() - started, 1)
            started = time.monotonic()
            spare.sendall(f'GET / HTTP/1.0\r\nHost: 127.0.0.1:{self.port}\r\n\r\n'.encode())
            self.assertIn(b'200', spare.recv(64))
            self.assertLess(time.monotonic() - started, 1)
            # An unused one is closed after the usual limit, also without new requests.
            self.assertEqual(unused.recv(1), b'')
            self.assertLess(time.monotonic() - started, c.Handler.timeout + 1)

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
        self.assertEqual(err.exception.code,409)
        with self.assertRaises(urllib.error.HTTPError) as err:self.request('/api/correct-research',{**body,'version':result['version']},{'X-Cockpit-Token':'wrong'})
        self.assertEqual(err.exception.code,403)

    def test_correction_marker_is_scoped_to_one_research_version(self):
        fields={'employer':'Synthetic correction marker','title':'Example role','url':'',
                'location':'','employment':'','priority':'','notes':'','next_step':''}
        with self.request('/api/manual',{'fields':fields}) as r:
            rid=json.load(r)['id']
        def latest():
            with self.request('/api/state') as r:
                return next(j for j in json.load(r)['jobs'] if j['id']==rid)
        edit={'id':rid,'version':latest()['research_version'],'patch':{'location':'Kiel'},
              'reason':'Ortsangabe korrigiert','edit_id':'EDIT-0123456789ABCDEF'}
        with self.assertRaises(urllib.error.HTTPError) as err:
            self.request('/api/correct-research',{**edit,'edit_id':'untrusted'})
        self.assertEqual(err.exception.code,400)
        with self.request('/api/correct-research',edit) as r:
            receipt=json.load(r)
            self.assertEqual(receipt['edit_id'],edit['edit_id'])
            version=receipt['version']
        self.assertEqual(latest()['last_correction_id'],edit['edit_id'])
        with self.request('/api/research-context?id='+edit['id']) as r:
            self.assertNotIn('last_correction_id',json.load(r)['jobs'][0])
        with self.request('/api/correct-research',{**edit,'version':version,'edit_id':None,'patch':{'location':'Berlin'}}):
            pass
        self.assertNotIn('last_correction_id',latest())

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
                self.assertEqual(r.headers['Cross-Origin-Resource-Policy'],'same-origin')
                self.assertEqual(r.headers['Content-Type'],mime)
                self.assertEqual(r.read(),(c.ROOT/filename).read_bytes())
        backend_paths = ['/' + name for name in c.BACKEND_FILES]
        for path in [*backend_paths, '/../cockpit.py', '/data/cockpit.sqlite3']:
            with self.assertRaises(urllib.error.HTTPError) as cm:self.request(path)
            self.assertEqual(cm.exception.code,404)
    def test_calendar_read_is_uncached_and_returns_only_configured_day(self):
        with self.request('/api/backup') as response:snapshot=response.read()
        before=c.calendar_today().isoformat()
        with self.request('/api/calendar') as response:
            self.assertEqual(response.headers['Cache-Control'],'no-store')
            calendar=json.load(response)
        self.assertEqual(set(calendar),{'calendar_today','calendar_timezone'})
        self.assertEqual(calendar['calendar_timezone'],c.calendar_timezone())
        self.assertIn(calendar['calendar_today'],{before,c.calendar_today().isoformat()})
        with self.request('/api/backup') as response:self.assertEqual(response.read(),snapshot)

    def test_state_identifies_active_database_and_application_build_without_writes(self):
        with self.request('/api/backup') as response:before=response.read()
        with self.request('/api/state') as response:state=json.load(response)
        self.assertEqual(state['active_database'],{'name':self.path.name,'path':str(self.path.resolve()),
                                                  'file_key':c.workspace_file_key(self.path.resolve())})
        self.assertEqual(state['application_build'], c.application_build(c.ROOT))
        with self.request('/api/backup') as response:self.assertEqual(response.read(),before)

    def test_recommendations_only_attach_to_matching_jobs_in_the_private_view(self):
        manifest = self.path.with_name(self.path.name + '.recommendations.json')
        self.addCleanup(manifest.unlink, missing_ok=True)

        def job():
            with self.request('/api/state') as response:
                return next(j for j in json.load(response)['jobs'] if j['id'] == 'SYN001')

        before = job()
        identity = {key:before['research'][key] for key in ('employer','title','url')}
        tip = dict(rank=2, note='Synthetic tip', sources=['https://example.org/posting'])
        entry = {**identity, **tip}
        document = dict(label='Test', jobs={'SYN001':entry})
        manifest.write_text(json.dumps(document))
        self.assertEqual(job(), {**before, 'recommendation':dict(label='Test', **tip)})
        with self.request('/api/research-context?id=SYN001') as response:
            self.assertNotIn(b'Synthetic tip', response.read())
        for patch in [dict(title='Other'),dict(employer='Other'),dict(url='https://example.org/other'),
                      dict(rank=True),dict(rank=0),dict(note=' '),dict(sources=['javascript:alert(1)'])]:
            with self.subTest(patch=patch):
                manifest.write_text(json.dumps(dict(label='Test', jobs={'SYN001':{**entry, **patch}})))
                self.assertEqual(job(), before)
        document['jobs']['SYN002'] = entry
        manifest.write_text(json.dumps(document))
        self.assertEqual(job(), before)
        manifest.write_bytes(b'{')
        self.assertEqual(job(), before)

    def test_state_review_list_is_database_specific_read_only_and_all_or_nothing(self):
        manifest = self.path.with_name(self.path.name + '.review-list.json')
        other_manifest = self.path.with_name('other.sqlite3.review-list.json')
        self.addCleanup(manifest.unlink, missing_ok=True)
        self.addCleanup(other_manifest.unlink, missing_ok=True)
        review_list = {'label': 'Ausgewählte Stellen', 'ids': ['SYN001']}
        valid = json.dumps(review_list, ensure_ascii=False).encode('utf-8')

        def state():
            with self.request('/api/state') as response:
                return json.load(response)

        with self.request('/api/backup') as response:
            backup = response.read()
        original_jobs = state()['jobs']
        other_manifest.write_bytes(valid)
        self.assertNotIn('review_list', state())
        manifest.write_bytes(valid)
        available = state()
        self.assertEqual(available['review_list'], review_list)
        self.assertEqual(available['jobs'], original_jobs)

        invalid = {
            'truncated': valid[:-1],
            'malformed UTF-8': b'\xff',
            'oversized': valid + b' ' * c.MAX_REVIEW_LIST_BYTES,
            'duplicate key': b'{"label":"A","ids":["Unknown"],"ids":["SYN001"]}',
            'duplicate ID': b'{"label":"A","ids":["SYN001","SYN001"]}',
            'stale ID': b'{"label":"A","ids":["SYN001","STALE-REVIEW-LIST"]}',
            'empty membership': b'{"label":"A","ids":[]}',
            'invalid ID type': b'{"label":"A","ids":["SYN001",1]}',
            'unencodable label': b'{"label":"\\ud800","ids":["SYN001"]}',
            'unexpected field': b'{"label":"A","ids":["SYN001"],"include_all":true}',
        }
        for reason, content in invalid.items():
            with self.subTest(reason=reason):
                manifest.write_bytes(content)
                unavailable = state()
                self.assertNotIn('review_list', unavailable)
                self.assertEqual(unavailable['jobs'], original_jobs)

        manifest.unlink()
        manifest.mkdir()
        try:
            self.assertNotIn('review_list', state())
        finally:
            manifest.rmdir()
        manifest.write_bytes(valid)
        self.assertEqual(state()['review_list'], review_list)
        with self.request('/api/backup') as response:
            self.assertEqual(response.read(), backup)

    def test_reject_cross_origin_host_and_missing_token(self):
        for headers in [{'Origin':'https://example.org'},{'X-Cockpit-Token':''},{'Host':'evil.example'},
                        {'Sec-Fetch-Site':'same-site'}]:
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
        options = dict(fields,notes='Keep these personal',work_model='Hybrid',hours='32',deadline_on='2027-01-20',
                       deadline_source_url=fields['url'],deadline_checked_on='2020-12-01',deadline_note='From listing')
        with self.assertRaises(urllib.error.HTTPError) as changed:
            self.request('/api/manual',{'fields':options})
        match, = json.load(changed.exception)['duplicates']
        self.assertEqual(match['research_version'],1)
        self.assertCountEqual(match['update_fields'],['hours','work_model','deadline_on'])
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
                backup=urllib.request.Request(base+'/api/backup',headers={'X-Cockpit-Token':state['csrf']})
                with urllib.request.urlopen(backup,timeout=1) as r:before=r.read()
                for case,raw in [('missing',None),('malformed',b'{"SYNTHETIC_PRIVATE_CONTENT":'),('encoding',b'\xffSYNTHETIC_PRIVATE_CONTENT')]:
                    with self.subTest(case=case):
                        if raw is not None:example.write_bytes(raw)
                        with self.assertRaises(urllib.error.HTTPError) as cm:
                            self.open_test_url(base+'/proposal.example.json')
                        response=cm.exception
                        self.assertEqual(response.code,503)
                        self.assertEqual(response.headers['Cache-Control'],'no-store')
                        self.assertIsNone(response.headers.get('Content-Disposition'))
                        self.assertEqual(json.load(response),{'error':'Die Beispielvorlage ist derzeit nicht verfügbar. Bitte die lokale Installation prüfen.'})
                        with urllib.request.urlopen(backup,timeout=3) as r:self.assertEqual(r.read(),before)
                # A corrected installation recovers without restarting or touching data.
                example.write_text('{"synthetic":true}',encoding='utf-8')
                with urllib.request.urlopen(base+'/proposal.example.json',timeout=3) as r:
                    self.assertEqual(r.status,200);self.assertEqual(json.load(r),{'synthetic':True})
                with urllib.request.urlopen(backup,timeout=3) as r:self.assertEqual(r.read(),before)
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
                receipt = json.load(response)
                event = receipt.pop('event')
                self.assertEqual(receipt, {'id': rid, 'version': version + 1, 'decision': decision})
            current = read_job()
            self.assertEqual(current['activity'][0], event)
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
            with self.request('/api/personal',{'id':rid,'personal':j['personal'],'version':version,'favorite':favorite,'cover_letter_draft':'Synthetic draft'}) as r:
                receipt = json.load(r)
            with self.request('/api/state') as r:current=next(j for j in json.load(r)['jobs'] if j['id']==rid)
            self.assertEqual(receipt, {'id':rid, 'version':version+1, 'event':current['activity'][0]})
            self.assertEqual('cover_letter_draft' in receipt['event']['fields'], version == 1)
            self.assertEqual(current['favorite'],favorite);self.assertEqual(current['personal'],j['personal']);self.assertEqual(current['cover_letter_draft'],'Synthetic draft')
        with self.assertRaises(urllib.error.HTTPError) as cm:self.request('/api/personal',{'id':rid,'personal':j['personal'],'version':3,'favorite':'yes'})
        self.assertEqual(cm.exception.code,400)

    def test_plan_from_another_day_is_refused_with_the_current_one(self):
        with self.request('/api/state') as response:job=next(j for j in json.load(response)['jobs'] if j['id'] == 'SYN001')
        with self.request('/api/backup') as response:before=response.read()
        with self.assertRaises(urllib.error.HTTPError) as cm:
            self.request('/api/personal', {'id':'SYN001', 'personal':{**job['personal'], 'notes':'Erledigt am 01.01.2020'},
                                           'version':job['personal_version'], 'plan_day':'2020-01-01'})
        self.assertEqual(cm.exception.code, 400)
        reply = json.load(cm.exception)
        self.assertEqual(reply, {'error':'Der Kalendertag hat gewechselt. Bitte „Heute“ aktualisieren und den Plan erneut prüfen.', **c.calendar_state()})
        with self.request('/api/backup') as response:self.assertEqual(response.read(), before)

    def test_snippet_http_save_conflict_and_state(self):
        doc={'id':None,'version':0,'title':'HTTP synthetic block','body':'Synthetic reusable text'}
        with self.request('/api/snippets',doc) as r:created=json.load(r)
        with self.request('/api/snippets',{**created,'body':'Edited synthetic text'}) as r:self.assertEqual(json.load(r)['version'],2)
        with self.assertRaises(urllib.error.HTTPError) as cm:self.request('/api/snippets',created)
        self.assertEqual(cm.exception.code,409)
        with self.request('/api/state') as r:state=json.load(r)
        item=next(s for s in state['snippets'] if s['id']==created['id']);self.assertEqual(item['body'],'Edited synthetic text')
        self.assertNotIn('Synthetic reusable text',state['jobs'][0]['cover_letter_draft'])

    def test_snippet_create_identity_cannot_repeat_or_overwrite(self):
        doc={'id':'TEXT-0123456789ABCDEF','version':0,'title':' Genau ','body':'Text bleibt exakt. '}
        with self.request('/api/snippets',doc) as r:
            self.assertEqual(json.load(r),{**doc,'title':'Genau','version':1})
        for invalid,code in [({'body':'Oops'},409),({'id':'TEXT-X'},400),
                             ({'version':2**64},400),({'version':False},400)]:
            with self.assertRaises(urllib.error.HTTPError) as cm:
                self.request('/api/snippets',{**doc,**invalid})
            self.assertEqual(cm.exception.code,code)
        with self.request('/api/state') as r:
            matches=[s for s in json.load(r)['snippets'] if s['id']==doc['id']]
        self.assertEqual(len(matches),1)
        self.assertEqual((matches[0]['body'],matches[0]['version']),(doc['body'],1))

    def test_write_state_backup_and_export(self):
        p={**self.state['jobs'][0]['personal'],'notes':'Synthetic HTTP edit'}
        with self.request('/api/personal',{'id':'SYN001','personal':p,'version':1,'cover_letter_draft':'HTTP protected draft'}) as r:self.assertEqual(json.load(r)['version'],2)
        with self.request('/api/proposals',proposal()) as r:pid=json.load(r)['proposal_ids'][0]
        with self.request('/api/resolve',{'id':pid,'accept':True}) as r:self.assertEqual(json.load(r)['state'],'accepted')
        with self.request('/api/state') as r:updated=json.load(r)
        self.assertEqual(next(j for j in updated['jobs'] if j['id']=='SYN001')['personal']['notes'],'Synthetic HTTP edit')
        self.assertEqual(next(j for j in updated['jobs'] if j['id']=='SYN001')['cover_letter_draft'],'HTTP protected draft')
        self.assertEqual(updated['calendar_timezone'],c.calendar_timezone())
        self.assertRegex(updated['calendar_today'],r'^\d{4}-\d{2}-\d{2}$')
        with self.request('/api/export.csv') as r:self.assertEqual(next(j for j in c.parse_csv(r.read()) if j['id']=='SYN001')['title'],'Updated synthetic title')
        with self.request('/api/backup') as r:raw=r.read()
        backup=Path(self.tmp.name)/'download.sqlite3';backup.write_bytes(raw)
        restored=Path(self.tmp.name)/'restored.sqlite3';c.restore(backup,restored)
        db=c.connect(restored);self.assertEqual(next(j for j in c.jobs(db) if j['id']=='SYN001')['personal']['notes'],'Synthetic HTTP edit');self.assertEqual(c.proposals(db)[0]['state'],'accepted');db.close()


class ServerLoopTests(unittest.TestCase):
    """The loop alone, with a listener that misbehaves in a planned way."""

    def answer_time(self, accept):
        class Quiet(BaseHTTPRequestHandler):
            timeout = 5

            def do_GET(self):
                self.send_response(200)
                self.send_header('Content-Length', '0')
                self.end_headers()

            def log_message(self, *_):
                pass

        class Server(c.HTTPServer):
            stopping = False

            def get_request(self):
                if self.stopping:
                    raise SystemExit
                return accept(super().get_request)

        with Server(('127.0.0.1', 0), Quiet) as server:
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            started = time.monotonic()
            with urllib.request.urlopen(f'http://127.0.0.1:{server.server_port}/', timeout=3) as response:
                self.assertEqual(response.status, 200)
            elapsed = time.monotonic() - started
            server.stopping = True
            with socket.create_connection(server.server_address):
                worker.join(3)
            self.assertFalse(worker.is_alive())
            return elapsed

    def test_a_connection_that_has_already_gone_does_not_block_the_server(self):
        def accept(take):
            first = take()
            with self.assertRaises(BlockingIOError):
                take()
            return first
        self.assertLess(self.answer_time(accept), 1)

    def test_a_refused_connection_is_not_retried_in_a_busy_loop(self):
        attempts = []

        def accept(take):
            attempts.append(time.monotonic())
            if attempts[-1] - attempts[0] < .4:
                raise OSError(errno.EMFILE, 'Too many open files')
            return take()
        self.assertGreaterEqual(self.answer_time(accept), .4)
        self.assertLess(len(attempts), 20)

if __name__=='__main__':unittest.main()
