#!/usr/bin/env python3
"""Standalone Wisphelm one-process fresh-vs-reused-browser comparison; not GhostRun."""
import argparse, hashlib, http.server, json, pathlib, socket, subprocess, tempfile, threading, time, os
from collections import Counter
p=argparse.ArgumentParser()
p.add_argument("binary",type=pathlib.Path);p.add_argument("--chrome",required=True,type=pathlib.Path)
p.add_argument("--count",type=int,default=25);p.add_argument("--warmup",type=int,default=5)
p.add_argument("--rounds",type=int,default=2)
p.add_argument("--evidence",type=pathlib.Path,required=True,help="New durable report directory; no profiles copied")
a=p.parse_args();assert 1<=a.count<=100 and 1<=a.warmup<=100 and 1<=a.rounds<=4
binary=a.binary.resolve();chrome=a.chrome.resolve();a.evidence.mkdir(mode=0o700)
root=pathlib.Path(tempfile.mkdtemp(prefix="wisphelm-reuse-timing-",dir="/tmp"))
HTML=b'''<!doctype html><title>QA fixture</title><label>Name <input id="name"></label><button id="submit" onclick="document.getElementById('result').textContent='Welcome '+document.getElementById('name').value">Submit</button><p id="result"></p>'''
hits=[]
class Fixture(http.server.BaseHTTPRequestHandler):
 def log_message(self,*_):pass
 def do_GET(self):
  hits.append(self.path)
  if self.path!='/index':self.send_error(404);return
  self.send_response(200);self.send_header('Content-Type','text/html; charset=utf-8')
  self.send_header('Content-Length',str(len(HTML)));self.send_header('Cache-Control','no-store')
  self.end_headers();self.wfile.write(HTML)
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Fixture)
threading.Thread(target=server.serve_forever,daemon=True).start()
origin=f'http://127.0.0.1:{server.server_port}'
def step(id,kind,value='',selector='',url=''):return dict(id=id,kind=kind,value=value,selector=selector,url=url)
def plan(i):
 name=f'QA Person {i:03d}'
 return dict(name=name,origin=origin,steps=[step('go','navigate',url=origin+'/index'),
 step('name','fill',name,'#name'),step('submit','click',selector='#submit'),
 step('text','assert:text','Welcome '+name),step('title','assert:title','QA fixture'),
 step('url','assert:url','/index'),step('element','assert:element',selector='#result')])
def write(p,obj):
 with p.open('x') as f:json.dump(obj,f,indent=2)
def group_members(pgid):
 alive=[]
 for item in pathlib.Path('/proc').iterdir():
  if not item.name.isdigit():continue
  try:
   row=(item/'stat').read_text().rsplit(')',1)[1].split()
   if int(row[2])==pgid and row[0]!='Z':alive.append(int(item.name))
  except (FileNotFoundError,PermissionError,ProcessLookupError):pass
 return alive
def closed(dir):
 pid=int((dir/'owner.pid').read_text());port=int((dir/'profile'/'DevToolsActivePort').read_text().splitlines()[0])
 start=time.monotonic();until=start+5
 while time.monotonic()<until and group_members(pid):time.sleep(.02)
 assert not group_members(pid),(pid,group_members(pid))
 with socket.socket() as sk:
  sk.settimeout(.3); assert sk.connect_ex(('127.0.0.1',port))!=0,(dir,port)
 return dict(ownerPid=pid,port=port,closed=True,closureVerificationSeconds=time.monotonic()-start)
def batch(kind,n,phase,order):
 base=pathlib.Path(tempfile.mkdtemp(prefix=f'{order}-{phase}-{kind}-',dir=root))
 q=[plan(i) for i in range(1,n+1)];(base/'plans.json').write_text(json.dumps([json.dumps(x,separators=(',',':')) for x in q]))
 before=len(hits);load_start=os.getloadavg()
 print('START',phase,kind,n,flush=True)
 start=time.monotonic()
 proc=subprocess.run([str(binary),'owned-reuse-proof' if kind=='reuse' else 'owned-fresh-proof',str(chrome),str(base)],
  env={'PATH':'/usr/bin:/bin','HOME':str(base),'TMPDIR':str(base),'LANG':'C.UTF-8'},
  capture_output=True,text=True,timeout=330)
 process_wall=time.monotonic()-start
 # Check browser ownership immediately after CLI return; record any bounded
 # asynchronous descendant teardown separately from the subprocess wall time.
 roots=list(base.glob('wisphelm-*'))
 lifecycle=[closed(x) for x in roots]
 wall=time.monotonic()-start;load_end=os.getloadavg()
 (base/'stdout.json').write_text(proc.stdout);(base/'stderr.txt').write_text(proc.stderr)
 r=json.loads(proc.stdout)
 assert proc.returncode==0 and r['passed'],(kind,proc.returncode,base,r.get('stage'),proc.stderr)
 reports=[r] if kind=='reuse' else r['reports']
 want=1 if kind=='reuse' else n
 assert len(reports)==want and all(x['passed'] for x in reports)
 assert len(roots)==want
 assert {x.name for x in roots}=={x['root'] for x in reports}
 cases=[c for x in reports for c in x['cases']]
 assert len(cases)==n and len({c['targetId'] for c in cases})==n and len({c['contextId'] for c in cases})==n
 for case,plan_doc in zip(cases,q):
  report=case['result']; assert case['disposed'] and report['passed'] and report['name']==plan_doc['name']
  assert not report['screenshot']
  assert [s['status'] for s in report['steps']]==['passed']*7
  assert [s['id'] for s in report['steps']]==[s['id'] for s in plan_doc['steps']]
  assert [s['action'] for s in report['steps']]==[s['kind'] for s in plan_doc['steps']]
 observed=hits[before:];assert [h for h in observed if h!='/favicon.ico']==['/index']*n,Counter(observed)
 trial={'kind':kind,'phase':phase,'order':order,'count':n,'wallSeconds':wall,'processWallSeconds':process_wall,'closureVerificationSeconds':wall-process_wall,'casesPerSecond':n/wall,
        'passed':n,'failed':0,'steps':n*7,'browserLaunches':want,'closedBrowsers':len(lifecycle),'contexts':n,'disposedContexts':n,
        'httpPaths':dict(Counter(observed)),'hostLoadStart':load_start,'hostLoadEnd':load_end,
        'base':str(base),'browserLifecycle':lifecycle,'reports':reports}
 write(a.evidence/f'trial-{order}.json',trial)
 print(json.dumps({k:v for k,v in trial.items() if k not in ('reports','browserLifecycle')}),flush=True)
 return trial
trials=[]
try:
 print('Evidence root:',root,'durable:',a.evidence,'fixture SHA256:',hashlib.sha256(HTML).hexdigest(),flush=True)
 sequence=[('fresh',a.warmup,'preflight'),('reuse',a.warmup,'preflight')]
 for i in range(a.rounds):
  for kind in (('reuse','fresh') if i%2==0 else ('fresh','reuse')):sequence.append((kind,a.count,'measure'))
 sequence.extend([('reuse',a.warmup,'postcheck'),('fresh',a.warmup,'postcheck')])
 for kind,n,phase in sequence:trials.append(batch(kind,n,phase,len(trials)+1))
 summary={'kind':'standalone native same parent process, not GhostRun CLI','fixtureSha256':hashlib.sha256(HTML).hexdigest(),
          'chrome':'159.0.8154.112','sandbox':True,'viewport':[800,600],
          'trials':[dict((k,v) for k,v in t.items() if k not in ('reports','browserLifecycle')) for t in trials],
          'method':'wall subprocess start through bounded owned group/port closure verification; process start-to-exit recorded separately; one native CLI per batch in both modes; new context/target each case; only browser lifetime differs; counterbalanced pairs, not broad claim'}
 write(a.evidence/'results.json',summary)
 print('COMPLETE',a.evidence,flush=True)
finally:server.shutdown();server.server_close()
