"""Non-root filesystem separation checks, NOT container or macOS tests."""
import base64
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import unittest
import urllib.request

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import cockpit as c
from test_http import free_test_port,wait_for_test_server

RUNTIME_FILES = ('cockpit.py', 'job_fields.py', 'proposal.example.json', 'static/index.html', 'static/app.js',
                 'static/locale.js', 'static/locale-page.js', 'static/locale-server.js',
                 'static/planning.js', 'static/finder.js', 'static/style.css',
                 'static/dashboard.css', 'static/detail.css', 'static/tools.css',
                 'static/proposal.example.csv')


class RuntimeBuildTests(unittest.TestCase):
    def test_only_shipped_program_files_determine_the_build(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'static').mkdir()
            for name in RUNTIME_FILES:
                (root / name).write_bytes(b'original')
            expected = c.application_build(root)
            self.assertRegex(expected, r'^[0-9a-f]{16}$')
            (root / 'unrelated.sqlite3').write_bytes(b'synthetic')
            for name in RUNTIME_FILES:
                with self.subTest(name=name):
                    (root / name).write_bytes(b'changed')
                    self.assertNotEqual(c.application_build(root), expected)
                    (root / name).write_bytes(b'original')
            self.assertEqual(c.application_build(root), expected)


@unittest.skipUnless(hasattr(os,'geteuid') and os.geteuid()!=0,
                     'Requires real non-root POSIX permissions; never claim a root run verifies this')
class ReadOnlySourceTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.root=Path(self.tmp.name).resolve()
        self.source=self.root/'source';self.source.mkdir()
        (self.source/'static').mkdir()
        for relative in RUNTIME_FILES:
            shutil.copyfile(c.ROOT/relative,self.source/relative)
        self.source_before={str(p.relative_to(self.source)):p.read_bytes()
                            for p in self.source.rglob('*') if p.is_file()}
        for path in self.source.rglob('*'):path.chmod(0o555 if path.is_dir() else 0o444)
        self.source.chmod(0o555)
        self.data=self.root/'data';self.data.mkdir(mode=0o700)
        self.path=self.data/'isolated.sqlite3';self.process=None

    def tearDown(self):
        try:
            if self.process is not None:
                if self.process.poll() is None:self.process.terminate()
                try:self.process.communicate(timeout=5)
                except subprocess.TimeoutExpired:
                    self.process.kill();self.process.communicate(timeout=5)
        finally:
            # Only our own synthetic directories. Restore fixture permissions for cleanup.
            for path in (self.source,self.source/'static',self.data):path.chmod(0o700)
            self.tmp.cleanup()

    def start(self):
        port=free_test_port();self.base=f'http://127.0.0.1:{port}'
        self.process=subprocess.Popen([sys.executable,'-B','-S',str(self.source/'cockpit.py'),
                         '--db',str(self.path),'serve','--port',str(port)],
                         cwd=self.source,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        self.state=wait_for_test_server(self.process,self.base,self.path)

    def request(self,path,body=None):
        request=urllib.request.Request(self.base+path,
            data=None if body is None else json.dumps(body).encode(),
            headers={'Content-Type':'application/json','Origin':self.base,
                     'X-Cockpit-Token':self.state['csrf']})
        with urllib.request.urlopen(request,timeout=3) as response:return response.read()

    def tables(self,path):
        db=c.validate_backup(path)
        try:return {table:[tuple(row) for row in db.execute('SELECT * FROM '+table+' ORDER BY rowid')]
                    for table in c.SCHEMA}
        finally:db.close()

    def test_readonly_program_writable_data_restart_and_restore(self):
        # Establish that the OS actually denies writes; chmod alone is not proof.
        with self.assertRaises(PermissionError):(self.source/'forbidden').write_text('synthetic')
        self.start()
        self.assertEqual(self.state['application_build'], c.application_build(self.source))
        for route, (filename, mime) in (c.STATIC_FILES | c.EXAMPLE_FILES).items():
            with self.subTest(route=route):
                actual = self.request(route)
                expected = (self.source/filename).read_bytes()
                if mime.startswith('application/json'):
                    self.assertEqual(json.loads(actual),json.loads(expected))
                else:
                    self.assertEqual(actual,expected)
        fields={'employer':'Synthetic Deployment','title':'Synthetic Role',
                'url':'https://example.org/deployment','location':'','employment':'',
                'priority':'','notes':'','next_step':''}
        rid=json.loads(self.request('/api/manual',{'fields':fields}))['id']
        job=next(j for j in json.loads(self.request('/api/state'))['jobs'] if j['id']==rid)
        self.request('/api/personal',{'id':rid,'version':job['personal_version'],
            'personal':{**job['personal'],'notes':'Synthetic protected note'},
            'cover_letter_draft':'Synthetic protected draft','favorite':True})
        self.request('/api/snippets',{'id':None,'version':0,'title':'Synthetic snippet','body':'Synthetic snippet text'})
        raw=self.request('/api/backup');before=self.tables(self.path)
        result=json.loads(self.request('/api/restore-copy',{'sqlite_base64':base64.b64encode(raw).decode()}))
        self.assertEqual(Path(result['path']).parent,self.data)
        self.assertTrue(result['active_unchanged'])
        self.assertEqual(self.tables(Path(result['path'])),before)
        self.assertEqual(self.tables(self.path),before)
        self.process.send_signal(signal.SIGINT);self.process.communicate(timeout=5)
        self.assertEqual(self.process.returncode,0)
        self.start()
        self.assertEqual(self.tables(self.path),before)
        persisted=next(j for j in json.loads(self.request('/api/state'))['jobs'] if j['id']==rid)
        self.assertEqual(persisted['personal']['notes'],'Synthetic protected note')
        self.assertEqual(persisted['cover_letter_draft'],'Synthetic protected draft')
        self.assertTrue(persisted['favorite'])
        # Docker commonly sends SIGTERM. Current app uses default termination,
        # not a graceful handler; verify already committed data survives it.
        self.process.terminate();self.process.communicate(timeout=5)
        self.assertEqual(self.process.returncode,-signal.SIGTERM)
        self.start();self.assertEqual(self.tables(self.path),before)
        self.assertEqual({str(p.relative_to(self.source)):p.read_bytes()
                          for p in self.source.rglob('*') if p.is_file()},self.source_before)
        self.assertFalse((self.source/'data').exists())

    def test_unwritable_data_fails_without_fallback_or_source_write(self):
        self.data.chmod(0o500)
        with self.assertRaises(PermissionError):self.path.write_bytes(b'synthetic')
        port=free_test_port()
        result=subprocess.run([sys.executable,'-B','-S',str(self.source/'cockpit.py'),
            '--db',str(self.path),'serve','--port',str(port)],cwd=self.source,
            capture_output=True,timeout=5)
        self.assertNotEqual(result.returncode,0)
        self.assertFalse(self.path.exists());self.assertFalse((self.source/'data').exists())
        self.assertEqual(list(self.data.iterdir()),[])
        self.assertEqual({str(p.relative_to(self.source)):p.read_bytes()
                          for p in self.source.rglob('*') if p.is_file()},self.source_before)


if __name__=='__main__':unittest.main()
