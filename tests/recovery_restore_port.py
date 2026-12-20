import sys,pathlib,tempfile,subprocess,signal,urllib.request,json,base64,shlex
root=pathlib.Path(__file__).resolve().parents[1];sys.path[:0]=[str(root),str(root/'tests')]
import cockpit as c
from test_http import free_test_port,wait_for_test_server
from test_cockpit import row,csv_bytes
with tempfile.TemporaryDirectory(prefix="O'Brien 園 • cockpit-restore-") as tmp:
    original=pathlib.Path(tmp)/'working original.sqlite3';db=c.connect(original);c.init(db);c.import_csv(db,csv_bytes([row(notes='Synthetic protected note')]));db.close()
    before=original.read_bytes();port=free_test_port();base=f'http://127.0.0.1:{port}'
    process=None
    def start(command,path):
        global process
        process=subprocess.Popen(command,cwd=tmp,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        return wait_for_test_server(process,base,path)
    def stop():
        if process and process.poll() is None:process.send_signal(signal.SIGINT)
        if process:process.communicate(timeout=5);assert process.returncode==0
    def tables(path):
        db=c.validate_backup(path)
        try:return {t:[tuple(r) for r in db.execute('SELECT * FROM '+t+' ORDER BY rowid')] for t in c.SCHEMA}
        finally:db.close()
    try:
        state=start([sys.executable,'-B',str(root/'cockpit.py'),'--db',str(original),'serve','--port',str(port)],original)
        backup=urllib.request.Request(base+'/api/backup',headers={'X-Cockpit-Token':state['csrf']})
        with urllib.request.urlopen(backup,timeout=3) as r:raw=r.read()
        req=urllib.request.Request(base+'/api/restore-copy',data=json.dumps({'sqlite_base64':base64.b64encode(raw).decode()}).encode(),headers={'Content-Type':'application/json','Origin':base,'X-Cockpit-Token':state['csrf']})
        with urllib.request.urlopen(req,timeout=3) as r:result=json.load(r)
        assert result['start_url']==base+'/' and result['active_unchanged']
        command=shlex.split(result['start_command']);assert command[-5:]==['serve','--mode','existing','--port',str(port)]
        restored=pathlib.Path(result['path']);assert restored!=original
        inspect=shlex.split(result['inspect_command'])
        assert inspect[:2]==[sys.executable,'-B'] and inspect[-3:]==['--db',str(restored),'inspect-db']
        check=subprocess.run(inspect,cwd=tmp,capture_output=True,check=True,timeout=10)
        assert json.loads(check.stdout)['counts']==result['counts']
        assert tables(restored)==tables(original)
        stop()
        state=start(command,restored) # Execute the actual returned command, without a shell.
        assert state['active_database']['path']==str(restored.resolve())
        assert state['jobs'][0]['personal']['notes']=='Synthetic protected note'
        assert tables(restored)==tables(original) and original.read_bytes()==before
    finally:stop()
    print('PASS generated native restore command: actual dynamic port preserved, same URL reopens new inactive copy after explicit own-server stop; six tables exact, original bytes unchanged, own servers stopped. No browser/Docker/Mac test.')
