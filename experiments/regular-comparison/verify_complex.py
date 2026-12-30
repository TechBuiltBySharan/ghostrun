#!/usr/bin/env python3
"""Real 24-step dynamic form through actual regular GhostRun suite CLI."""
import argparse, http.server, json, pathlib, struct, subprocess, tempfile, threading
import xml.etree.ElementTree as ET
from complex_fixture import HTML,plan
p=argparse.ArgumentParser()
for x in ('node','cli','chrome','wisphelm'):p.add_argument('--'+x,required=True)
a=p.parse_args();root=pathlib.Path(tempfile.mkdtemp(prefix='ghostrun-regular-complex-',dir='/tmp'));project=root/'project';project.mkdir(mode=0o700);home=root/'home';home.mkdir(mode=0o700);dot=project/'.ghostrun';dot.mkdir(mode=0o700);(dot/'config.json').write_text(json.dumps({'version':'1.0','policies':{'allowAiInCi':'off'}}));logs=root/'logs';logs.mkdir();env={'PATH':'/usr/bin:/bin','HOME':str(home),'TMPDIR':str(root),'LANG':'C.UTF-8','GHOSTRUN_QUIET':'1'}
hits=[];other_hits=[]
class Other(http.server.BaseHTTPRequestHandler):
 def do_GET(self):other_hits.append(self.path);self.send_response(418);self.end_headers()
 def log_message(self,*_):pass
other=http.server.ThreadingHTTPServer(('127.0.0.1',0),Other);threading.Thread(target=other.serve_forever,daemon=True).start()
class Fixture(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  hits.append(self.path)
  if self.path=='/redirect':self.send_response(302);self.send_header('Location',f'http://127.0.0.1:{other.server_port}/forbidden');self.end_headers();return
  if self.path=='/index':body=HTML;ct='text/html; charset=utf-8'
  elif self.path in ('/api-first','/api-last'):body=b'{"ok":true}';ct='application/json'
  else:self.send_response(404);self.end_headers();return
  self.send_response(200);self.send_header('Content-Type',ct);self.send_header('Content-Length',str(len(body)));self.send_header('Cache-Control','no-store');self.send_header('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");self.end_headers();self.wfile.write(body)
 def log_message(self,*_):pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Fixture);threading.Thread(target=server.serve_forever,daemon=True).start();origin=f'http://127.0.0.1:{server.server_port}'
def cli(label,*cmd,expected=0):
 r=subprocess.run([a.node,a.cli,*cmd],cwd=project,env=env,capture_output=True,text=True,timeout=100);(logs/(label+'.stdout')).write_text(r.stdout);(logs/(label+'.stderr')).write_text(r.stderr);assert r.returncode==expected,(label,r.returncode,expected,r.stdout,r.stderr);return r.stdout
def node(id,action,**kw):return dict(id=id,type='action',action=action,**kw)
def api(leaf):return [node('get','http:request',method='GET',url=origin+leaf),node('status','assert:response',assertType='status',expected=200),node('json','assert:response',assertType='json:path',path='$.ok',expected=True)]
def ui(case):return [node(s['id'],s['kind'],**{k:s[k] for k in ('url','selector','value') if s[k]}) for s in plan(origin,'QA Person',case)['steps']]
flows={'first':api('/api-first'),'last':api('/api-last'),**{'ui-'+c:ui(c) for c in ('pass','wrong','redirect','timeout','disabled')}}
cases={'pass':None,'wrong':15,'redirect':1,'timeout':18,'disabled':16}
try:
 for name,nodes in flows.items():
  f=root/(name+'.json');f.write_text(json.dumps({'version':'1.0.0','flow':{'name':name,'graph':{'nodes':nodes,'edges':[]}}}));cli('import-'+name,'flow:import',str(f))
 for case in cases:
  cli('create-'+case,'suite:create',case)
  for member in ('first','ui-'+case,'last'):cli('add-'+case+'-'+member,'suite:add',case,member)
 results=[]
 for driver,flag in [('playwright',['--comparison-playwright',a.chrome]),('wisphelm-v0.0.4',['--comparison-wisphelm-v0.0.4',a.wisphelm,a.chrome])]:
  for case,failstep in list(cases.items())+[('pass',None)]:
   n=len(results);before=len(hits);r=json.loads(cli(f'{driver}-{case}-{n}','suite:run',case,'--ci','--no-ai','--output','json','--reporter','junit',*flag,expected=int(failstep is not None)));assert r['success']==(failstep is None) and r['total']==3 and [x['passed'] for x in r['results']]==[True,failstep is None,True];assert [x for x in hits[before:] if x!='/favicon.ico']==['/api-first','/redirect' if case=='redirect' else '/index','/api-last'] and not other_hits
   j=ET.parse(r['junitPath'] if pathlib.Path(r['junitPath']).is_absolute() else project/r['junitPath']).getroot();assert (int(j.attrib['tests']),int(j.attrib['failures']))==(3,int(failstep is not None))
   for i,z in enumerate(r['results']):
    folder=dot/'runs'/z['runId'];steps=[json.loads(line) for line in (folder/'steps.jsonl').read_text().splitlines()];statuses=[x['status'] for x in steps];wanted=['passed']*3 if i!=1 else (['passed']*24 if failstep is None else ['passed']*(failstep-1)+['failed']+['skipped']*(24-failstep));assert statuses==wanted,(driver,case,statuses,wanted)
    if i==1:
     shots=list((folder/'screenshots').glob('*.png'));assert bool(shots)==(failstep is not None and case!='redirect'),(driver,case,shots)
     for shot in shots:
      raw=shot.read_bytes();assert raw[:8]==b'\x89PNG\r\n\x1a\n' and raw[12:16]==b'IHDR' and struct.unpack('>II',raw[16:24])==(800,600)
   results.append({'driver':driver,'case':case,'failedStep':failstep,'passed':failstep is None});print(json.dumps(results[-1]),flush=True)
 # Wrong binary/flag must not allow v0.0.4 silently through the existing v0.0.3 slot.
 before=len(hits);r=json.loads(cli('reject-version-mismatch','suite:run','pass','--ci','--no-ai','--output','json','--reporter','junit','--comparison-wisphelm',a.wisphelm,a.chrome,expected=1));assert [x['passed'] for x in r['results']]==[True,False,True];assert hits[before:]==['/api-first','/api-last']
 print('All complex suites verified. Evidence:',root,flush=True)
finally:server.shutdown();other.shutdown();server.server_close();other.server_close()
