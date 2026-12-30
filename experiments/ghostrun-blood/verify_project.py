#!/usr/bin/env python3
"""End-to-end project CLI test. Entirely synthetic, append-only temp project."""
import concurrent.futures
import http.server
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys
import tempfile
import threading
import time
import xml.etree.ElementTree as ET

binary = Path(sys.argv[1]).resolve()
base = Path(tempfile.mkdtemp(prefix='ghostrun-blood-project-'))
project = base / 'project'; project.mkdir()
legacy = project / '.ghostrun'; legacy.mkdir(); (legacy / 'untouched.txt').write_text('keep')
requests = []

class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        requests.append(self.path)
        if self.path == '/slow': time.sleep(3)
        self.send_response(200); self.send_header('Content-Type','application/json'); self.end_headers()
        try: self.wfile.write(b'{"ok":true, "user":{"id":42}}')
        except (BrokenPipeError, ConnectionResetError): pass
    def log_message(self,*_): pass

server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Fixture)
threading.Thread(target=server.serve_forever,daemon=True).start()
origin=f'http://127.0.0.1:{server.server_port}'
store=project/'.ghostrun-blood'

def flow(name, expected=200, slow=False):
    return {'version':'1.0.0','flow':{'name':name,'graph':{'nodes':[
        {'id':'g','type':'action','action':'http:request','method':'GET','url':origin+('/slow' if slow else '/health')},
        {'id':'a','type':'action','action':'assert:response','assert':'status','expected':expected},
        {'id':'j','type':'action','action':'assert:response','assert':'json:path','path':'$.user.id','expected':42},
    ],'edges':[{'source':'g','target':'a'},{'source':'a','target':'j'}]}}}

def write(name,data):
    path=project/name; path.write_text(json.dumps(data),encoding='utf-8'); return path

def invoke(*args, code=0):
    p=subprocess.run([str(binary),*map(str,args)],capture_output=True,text=True,timeout=20)
    assert p.returncode==code,(args,p.returncode,p.stdout,p.stderr)
    return json.loads(p.stdout) if p.stdout.strip() else None

def check_manifest(m, passed, counts):
    assert m['version']=='0.0.11' and m['schemaVersion']==1
    r=m['report']; assert r['success'] is passed
    assert tuple(r[k] for k in ('total','passed','failed'))==counts
    path=store/'runs'/m['runId']; assert path.is_dir()
    assert (path/'started').read_text().strip()==m['runId'] and (path/'complete').read_text().strip()==m['runId']
    assert json.loads((path/'manifest.json').read_text())==m
    root=ET.parse(path/'junit.xml').getroot(); assert int(root.attrib['tests'])==max(1,counts[0]); assert int(root.attrib['failures'])==(counts[2] if counts[0] else 1)
    assert invoke('show',project,m['runId'])==m
    if sys.platform=='linux':
        assert path.stat().st_mode&0o777==0o700
        for leaf in ('junit.xml','manifest.json','complete','started'): assert (path/leaf).stat().st_mode&0o777==0o600
    return m['runId']

try:
    write('good.json',flow('Good')); write('bad.json',flow('Bad',201)); write('slow.json',flow('Slow',slow=True))
    assert invoke('run',project,'good.json',code=2) is None and not store.exists()
    assert invoke('init',project)=={'initialized':True,'existing':False}
    original=(store/'project.json').read_bytes(); assert invoke('init',project)=={'initialized':True,'existing':True}
    assert (store/'project.json').read_bytes()==original and (legacy/'untouched.txt').read_text()=='keep'
    assert (store/'.gitignore').read_text()=='runs/\n'
    print('PASS init is isolated and idempotent')
    before=len(requests); assert invoke('suite:create',project,'smoke','good.json')['flows']==['good.json']
    manifest=(store/'suites'/'smoke.json').read_bytes()
    assert invoke('suite:create',project,'smoke','bad.json',code=2) is None
    assert (store/'suites'/'smoke.json').read_bytes()==manifest
    assert invoke('suite:create',project,'empty',code=2) is None
    assert invoke('suite:create',project,'../escape','good.json',code=2) is None
    assert invoke('suite:create',project,'duplicate','good.json','good.json',code=2) is None
    assert invoke('suite:list',project)==[{'schemaVersion':1,'name':'smoke','flows':['good.json']}]
    assert len(requests)==before
    print('PASS named suites validate and cannot overwrite existing config')
    good=invoke('suite:run',project,'smoke'); ids=[check_manifest(good,True,(1,1,0))]
    bad=invoke('run',project,'bad.json',code=1); ids.append(check_manifest(bad,False,(1,0,1)))
    assert [s['status'] for s in bad['report']['results'][0]['steps']]==['passed','failed','skipped']
    empty=invoke('run',project,code=1); ids.append(check_manifest(empty,False,(0,0,0)))
    missing=invoke('run',project,'missing.json',code=1); ids.append(check_manifest(missing,False,(1,0,1)))
    print('PASS persisted pass/fail/empty/missing with readable evidence')
    rerun=invoke('suite:run',project,'smoke'); ids.append(check_manifest(rerun,True,(1,1,0)))
    assert len(set(ids))==len(ids)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        items=list(pool.map(lambda _: invoke('suite:run',project,'smoke'),range(4)))
    for item in items: ids.append(check_manifest(item,True,(1,1,0)))
    assert len(set(ids))==len(ids)
    print('PASS repeated and four concurrent runs never share evidence')
    before=len(requests); run_count=len(list((store/'runs').iterdir()))
    assert invoke('run',project,'../outside.json',code=2) is None
    assert len(list((store/'runs').iterdir()))==run_count and len(requests)==before
    outside=base/'outside.json'; outside.write_text(json.dumps(flow('Outside')))
    if sys.platform=='linux':
        (project/'link.json').symlink_to(outside)
        outside_dir=base/'outside-dir'; outside_dir.mkdir(); (outside_dir/'flow.json').write_text(json.dumps(flow('Outside parent')))
        (project/'dir-link').symlink_to(outside_dir,target_is_directory=True)
        for path in ('link.json','dir-link/flow.json'):
            assert invoke('suite:create',project,'unsafe',path,code=2) is None
            check_manifest(invoke('run',project,path,code=1),False,(1,0,1))
        assert len(requests)==before
        other=base/'other-project'; other.mkdir(); (other/'.ghostrun-blood').symlink_to(store,target_is_directory=True)
        assert invoke('init',other,code=2) is None
        assert invoke('history',other,code=2) is None
        print('PASS rejects traversal and symbolic-link storage/input without requests')
    # Interrupt a child we started ourselves, while its local HTTP request is still active.
    existing={x.name for x in (store/'runs').iterdir()}; before=len(requests)
    proc=subprocess.Popen([str(binary),'run',str(project),'slow.json'],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
    try:
        deadline=time.monotonic()+5
        while len(requests)==before and time.monotonic()<deadline: time.sleep(.005)
        assert requests[before:]==['/slow'],requests[before:]
        proc.kill(); proc.communicate(timeout=5)
    finally:
        if proc.poll() is None: proc.kill(); proc.communicate(timeout=5)
    new={x.name for x in (store/'runs').iterdir()}-existing; assert len(new)==1; interrupted=new.pop()
    assert not (store/'runs'/interrupted/'complete').exists()
    rows=invoke('history',project); by_id={r['runId']:r for r in rows}
    assert by_id[interrupted]['status']=='incomplete'; assert invoke('show',project,interrupted,code=2) is None
    for rid in ids: assert by_id[rid]['status'] in ('passed','failed')
    print('PASS interrupted real run never appears green')
    # Construct synthetic forged/mismatched evidence in a fresh directory, never alter real reports.
    rid='r1798592400000-00000000000000000000000000000000'; invalid=store/'runs'/rid; invalid.mkdir()
    fake=json.loads(json.dumps(good)); fake['runId']=rid
    (invalid/'started').write_text(rid+'\n'); (invalid/'complete').write_text(rid+'\n'); (invalid/'manifest.json').write_text(json.dumps(fake)); (invalid/'junit.xml').write_text('<testsuite tests="1" failures="1"/>')
    rows=invoke('history',project); assert {r['runId']:r['status'] for r in rows}[rid]=='incomplete'
    assert invoke('show',project,rid,code=2) is None
    assert invoke('show',project,'../../outside',code=2) is None
    print('PASS mismatched XML/manifest and unsafe run IDs never appear green')
    # Local time with real persisted evidence; no alpha.18 speed claim from this test.
    times=[]
    for _ in range(8):
        start=time.perf_counter(); result=invoke('suite:run',project,'smoke'); times.append((time.perf_counter()-start)*1000)
        check_manifest(result,True,(1,1,0))
    print(json.dumps({'persistent_native_ms_median':round(statistics.median(times),2),'samples_ms':[round(t,2) for t in times]},indent=2))
    print('Reports retained at',base)
finally:
    server.shutdown(); server.server_close()
