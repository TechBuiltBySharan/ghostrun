#!/usr/bin/env python3
"""Synthetic browser fixture through native CLI; --contract-only requires no Chromium."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import http.server
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import xml.etree.ElementTree as ET

p=argparse.ArgumentParser();p.add_argument('binary',type=Path);p.add_argument('--node',default=shutil.which('node'));p.add_argument('--bridge',type=Path,default=Path(__file__).resolve().parent/'browser'/'bridge.mjs');p.add_argument('--contract-only',action='store_true');args=p.parse_args()
binary=args.binary.resolve();node=Path(args.node).resolve();bridge=args.bridge.resolve()
base=Path(tempfile.mkdtemp(prefix='ghostrun-browser-'));project=base/'project';project.mkdir();store=project/'.ghostrun-blood'
requests=[];other_requests=[]
html=b'''<!doctype html><title>QA fixture</title><label>Name <input id="name"></label><button id="submit" onclick="document.getElementById('result').textContent='Welcome '+document.getElementById('name').value">Submit</button><p id="result"></p>'''
class Other(http.server.BaseHTTPRequestHandler):
    def do_GET(self): other_requests.append(self.path);self.send_response(200);self.end_headers();self.wfile.write(b'no')
    def log_message(self,*_):pass
other=http.server.ThreadingHTTPServer(('127.0.0.1',0),Other);threading.Thread(target=other.serve_forever,daemon=True).start()
class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        requests.append(self.path)
        if self.path=='/redirect':
            self.send_response(302);self.send_header('Location',f'http://127.0.0.1:{other.server_port}/forbidden');self.end_headers();return
        if self.path.startswith('/api'):
            self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(b'{"ok":true}');return
        self.send_response(200);self.send_header('Content-Type','text/html');self.end_headers();self.wfile.write(html)
    def log_message(self,*_):pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Fixture);threading.Thread(target=server.serve_forever,daemon=True).start();origin=f'http://127.0.0.1:{server.server_port}'

def fixture(name,wrong=False):
    steps=[{'id':'go','type':'action','action':'navigate','url':origin+'/index'},
           {'id':'name','type':'action','action':'fill','selector':'#name','value':'QA Person'},
           {'id':'submit','type':'action','action':'click','selector':'#submit'},
           {'id':'text','type':'action','action':'assert:text','value':'Impossible' if wrong else 'Welcome QA Person'},
           {'id':'title','type':'action','action':'assert:title','value':'QA fixture'},
           {'id':'url','type':'action','action':'assert:url','value':'/index'},
           {'id':'element','type':'action','action':'assert:element','selector':'#result'}]
    return {'version':'1.0.0','flow':{'name':name,'graph':{'nodes':steps,'edges':[{'source':a['id'],'target':b['id']} for a,b in zip(steps,steps[1:])]}}}

def api_fixture(name,url='/api',expected=200):
    return {'version':'1.0.0','flow':{'name':name,'graph':{'nodes':[
      {'id':'get','type':'action','action':'http:request','method':'GET','url':origin+url},
      {'id':'status','type':'action','action':'assert:response','assertType':'status','expected':expected},
      {'id':'json','type':'action','action':'assert:response','assertType':'json:path','path':'$.ok','expected':True},
    ],'edges':[]}}}

def write(name,f): (project/name).write_text(json.dumps(f));return name

def invoke(*a,code=0,env=None):
    r=subprocess.run([str(binary),*map(str,a)],capture_output=True,text=True,timeout=95,env=env)
    assert r.returncode==code,(a,r.returncode,r.stdout,r.stderr)
    return json.loads(r.stdout) if r.stdout.strip() else None

def run(flow,code,adapter=bridge,env=None):
    m=invoke('browser:run',project,node,adapter,flow,code=code,env=env)
    assert m['version']=='0.0.10' and m['suiteName']=='browser' and m['report']['success'] is (code==0)
    assert invoke('show',project,m['runId'])==m
    xml=ET.parse(store/'runs'/m['runId']/'junit.xml').getroot();assert int(xml.attrib['failures'])==int(code!=0)
    return m

def mixed_run(name,code,adapter=bridge,env=None,counts=None):
    m=invoke('suite:run',project,name,node,adapter,code=code,env=env)
    assert m['version']=='0.0.10' and m['suiteName']==name and m['report']['success'] is (code==0)
    assert invoke('show',project,m['runId'])==m
    xml=ET.parse(store/'runs'/m['runId']/'junit.xml').getroot()
    if counts:
        assert tuple(m['report'][k] for k in ('total','passed','failed'))==counts
        assert (int(xml.attrib['tests']),int(xml.attrib['failures']))==(counts[0],counts[2])
    assert [x.attrib['name'] for x in xml.findall('testcase')]==[x['name'] for x in m['report']['results']]
    return m

def mcp_mixed(name, expected, env=None, configured=True):
    reqs=[{'jsonrpc':'2.0','id':1,'method':'initialize','params':{'protocolVersion':'2025-11-25','capabilities':{},'clientInfo':{'name':'mixed-fixture','version':'1'}}},
          {'jsonrpc':'2.0','method':'notifications/initialized'},
          {'jsonrpc':'2.0','id':2,'method':'tools/call','params':{'name':'ghostrun_run_suite','arguments':{'name':name}}}]
    ar=[str(binary),'mcp:serve',str(project)]
    if configured:ar.extend([str(node),str(bridge)])
    proc=subprocess.run(ar,input=''.join(json.dumps(x)+'\n' for x in reqs),capture_output=True,text=True,env=env,timeout=95)
    assert proc.returncode==0,(proc.stdout,proc.stderr)
    replies=[json.loads(x) for x in proc.stdout.splitlines()]
    assert [x['id'] for x in replies]==[1,2]
    result=replies[1]['result'];summary=result['structuredContent']
    assert result['isError'] is not expected and summary['success'] is expected
    if configured:
        saved=invoke('show',project,summary['runId'])
        assert saved['report']['success'] is expected
        assert (project/summary['junitPath']).is_file()
    return summary

try:
    invoke('init',project);good=write('good.json',fixture('Browser good'));bad=write('bad.json',fixture('Browser deliberate fail',True))
    external=fixture('Unsupported target');external['flow']['graph']['nodes'][0]['url']='https://example.invalid/';external=write('external.json',external)
    malformed=fixture('Unsupported last node');malformed['flow']['graph']['nodes'][-1]['action']='evaluate';malformed=write('malformed.json',malformed)
    before=len(requests);run(external,1);run(malformed,1);assert len(requests)==before
    print('PASS whole browser graph refused prior to browser launch')
    fake=base/'inconsistent.mjs';fake.write_text("const p=JSON.parse(process.argv[2]); console.log(JSON.stringify({name:p.name,passed:true,error:'',durationMs:0,steps:p.steps.map((s,i)=>({index:i+1,id:s.id,action:s.kind,status:'passed',durationMs:0,httpStatus:0,error:''})),screenshot:''}));process.exitCode=1;")
    m=run(good,1,fake);assert 'status/evidence mismatch' in m['report']['results'][0]['error']
    fake2=base/'bad.mjs';fake2.write_text("console.log('broken evidence');process.exitCode=0;")
    m=run(good,1,fake2);assert 'invalid evidence' in m['report']['results'][0]['error']
    print('PASS native bridge contract fails closed on bogus exit/evidence')
    missing_env=dict(os.environ,PLAYWRIGHT_BROWSERS_PATH=str(base/'absent-browsers'))
    m=run(good,1,env=missing_env);assert m['report']['results'][0]['steps'][0]['status']=='failed'
    assert len(requests)==before
    print('PASS actual bridge missing browser fails without HTTP')
    api=write('api.json',api_fixture('API first','/api-first'))
    later=write('later.json',api_fixture('API last','/api-last'))
    failing_api=write('api-fail.json',api_fixture('API deliberate fail','/api-fail',500))
    before=len(requests)
    invoke('suite:create',project,'legacy',api)
    saved=invoke('suite:create-mixed',project,'combined','api:'+api,'browser:'+good,'api:'+later)
    assert saved=={'schemaVersion':2,'name':'combined','cases':[{'kind':'api','path':api},{'kind':'browser','path':good},{'kind':'api','path':later}]}
    assert {x['name']:x for x in invoke('suite:list',project)}=={'combined':saved,'legacy':{'schemaVersion':1,'name':'legacy','flows':[api]}}
    original=(store/'suites'/'combined.json').read_bytes()
    for name,specs in [
      ('combined',['browser:'+bad]),
      ('wrong-kind',['api:'+good,'browser:'+api]),
      ('duplicate',['browser:'+good,'api:'+good]),
      ('untyped',[good]),('unsupported',['other:'+good]),
      ('empty',[]),('traversal',['browser:../good.json']),
      ('api-only',['api:'+api]),('invalid-flow',['browser:'+malformed]),
    ]:
        assert invoke('suite:create-mixed',project,name,*specs,code=2) is None
    assert (store/'suites'/'combined.json').read_bytes()==original
    assert invoke('suite:run',project,'combined',code=2) is None
    assert invoke('suite:run',project,'legacy',node,bridge,code=2) is None
    assert len(requests)==before
    print('PASS mixed suite typed manifest, legacy list, invalid creation, missing runtime preflight')
    # A failed browser must not mark the suite green; unrelated API cases remain runnable.
    m=mixed_run('combined',1,env=missing_env,counts=(3,2,1))
    assert [r['name'] for r in m['report']['results']]==['API first','Browser good','API last']
    assert [r['passed'] for r in m['report']['results']]==[True,False,True] and requests[before:]==['/api-first','/api-last']
    print('PASS missing browser records one failure and preserves independent API cases')
    before=len(requests);summary=mcp_mixed('combined',False,configured=False)
    assert 'runId' not in summary and len(requests)==before
    before=len(requests);summary=mcp_mixed('combined',False,env=missing_env)
    assert (summary['total'],summary['passed'],summary['failed'])==(3,2,1) and requests[before:]==['/api-first','/api-last']
    print('PASS MCP mixed suite requires configured runtime and fails on missing browser')

    before=len(requests)
    m=mixed_run('combined',1,adapter=fake,counts=(3,2,1))
    assert 'status/evidence mismatch' in m['report']['results'][1]['error'] and requests[before:]==['/api-first','/api-last']
    print('PASS malformed browser evidence fails mixed suite')
    invoke('suite:create-mixed',project,'bad-browser','api:'+api,'browser:'+bad,'api:'+later)
    invoke('suite:create-mixed',project,'bad-api','api:'+failing_api,'browser:'+good)
    # Inject a new invalid manifest only inside this disposable fixture project.
    (store/'suites'/'invalid-schema.json').write_text(json.dumps({'schemaVersion':2,'name':'invalid-schema','cases':[]}))
    before=len(requests)
    assert invoke('suite:run',project,'invalid-schema',node,bridge,code=2) is None
    assert len(requests)==before
    print('PASS empty saved mixed suite rejected before HTTP')
    if not args.contract_only:
        m=run(good,0);assert [s['status'] for s in m['report']['results'][0]['steps']]==['passed']*7
        print('PASS actual seven-step native -> Chromium UI flow')
        m=run(bad,1);r=m['report']['results'][0];assert [s['status'] for s in r['steps']]==['passed']*3+['failed']+['skipped']*3
        shot=store/'runs'/m['runId']/r['screenshot'];assert r['screenshot']=='browser-1.png' and shot.read_bytes()[:8]==b'\x89PNG\r\n\x1a\n'
        if os.name=='posix':assert shot.stat().st_mode&0o777==0o600
        print('PASS actual browser failure, skip evidence and PNG screenshot')
        redirect=fixture('Cross-origin redirect');redirect['flow']['graph']['nodes'][0]['url']=origin+'/redirect';run(write('redirect.json',redirect),1)
        assert not other_requests,other_requests
        print('PASS cross-origin navigation blocked before reaching second fixture')
        # Run real mixed suites twice; each run must have unique, readable persisted evidence.
        ids=[]
        for _ in range(2):
            before=len(requests);m=mixed_run('combined',0,counts=(3,3,0));ids.append(m['runId'])
            assert requests[before]=='/api-first' and requests[-1]=='/api-last' and '/index' in requests[before+1:-1]
        assert len(set(ids))==2
        print('PASS repeated real API-Chromium-API named suite, one ordered report')
        before=len(requests);m=mixed_run('bad-browser',1,counts=(3,2,1))
        r=m['report']['results'][1];assert r['screenshot']=='browser-2.png'
        shot=store/'runs'/m['runId']/r['screenshot'];assert shot.read_bytes()[:8]==b'\x89PNG\r\n\x1a\n'
        assert [x['passed'] for x in m['report']['results']]==[True,False,True] and requests[-1]=='/api-last'
        print('PASS real mixed browser failure retains global screenshot index and later API case')
        before=len(requests);m=mixed_run('bad-api',1,counts=(2,1,1))
        assert [x['passed'] for x in m['report']['results']]==[False,True] and requests[before]=='/api-fail' and '/index' in requests[before+1:]
        print('PASS real mixed API failure retains independent passing browser case')
        summary=mcp_mixed('combined',True)
        assert (summary['total'],summary['passed'],summary['failed'])==(3,3,0)
        summary=mcp_mixed('bad-browser',False)
        assert (summary['total'],summary['passed'],summary['failed'])==(3,2,1)
        print('PASS actual MCP mixed browser pass and fail verdicts')


    rows=invoke('history',project);assert rows and all(r['status'] in ('passed','failed') for r in rows)
    print('Browser run evidence retained at',base)
finally:
    server.shutdown();server.server_close();other.shutdown();other.server_close()
