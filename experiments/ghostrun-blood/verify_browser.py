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

p=argparse.ArgumentParser();p.add_argument('binary',type=Path);p.add_argument('--node',default=shutil.which('node'));p.add_argument('--contract-only',action='store_true');args=p.parse_args()
binary=args.binary.resolve();node=Path(args.node).resolve();bridge=Path(__file__).resolve().parent/'browser'/'bridge.mjs'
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

def write(name,f): (project/name).write_text(json.dumps(f));return name

def invoke(*a,code=0,env=None):
    r=subprocess.run([str(binary),*map(str,a)],capture_output=True,text=True,timeout=95,env=env)
    assert r.returncode==code,(a,r.returncode,r.stdout,r.stderr)
    return json.loads(r.stdout) if r.stdout.strip() else None

def run(flow,code,adapter=bridge,env=None):
    m=invoke('browser:run',project,node,adapter,flow,code=code,env=env)
    assert m['version']=='0.0.5' and m['suiteName']=='browser' and m['report']['success'] is (code==0)
    assert invoke('show',project,m['runId'])==m
    xml=ET.parse(store/'runs'/m['runId']/'junit.xml').getroot();assert int(xml.attrib['failures'])==int(code!=0)
    return m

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
    rows=invoke('history',project);assert rows and all(r['status'] in ('passed','failed') for r in rows)
    print('Browser run evidence retained at',base)
finally:
    server.shutdown();server.server_close();other.shutdown();other.server_close()
