#!/usr/bin/env python3
"""Real native Chromium context reuse/isolation proof, no speed claim."""
import argparse, http.server, json, pathlib, socket, struct, subprocess, tempfile, threading, time
p=argparse.ArgumentParser()
p.add_argument("binary",type=pathlib.Path)
p.add_argument("--chrome",required=True,type=pathlib.Path)
p.add_argument("--evidence",type=pathlib.Path,help="New durable evidence directory, no profiles copied")
a=p.parse_args(); binary=a.binary.resolve(); chrome=a.chrome.resolve()
root=pathlib.Path(tempfile.mkdtemp(prefix="wisphelm-reuse-verify-",dir="/tmp"))
if a.evidence:a.evidence.mkdir(mode=0o700)
HTML=b'''<!doctype html><title>Isolation fixture</title><h1>Browser context check</h1>
<p id="cookie"></p><p id="local"></p><p id="session"></p><p id="window"></p>
<label>Test value <input id="value" type="text"></label><button id="write">Write synthetic state</button>
<button id="popup">Create test tab</button><p id="marker"></p>
<script>
const q=id=>document.getElementById(id);
function paint(){
 const c=document.cookie.split('; ').find(x=>x.startsWith('wisp_fixture='));
 q('cookie').textContent='Cookie: '+(c?c.split('=')[1]:'empty');
 q('local').textContent='Local: '+(localStorage.getItem('wisp_fixture')||'empty');
 q('session').textContent='Session: '+(sessionStorage.getItem('wisp_fixture')||'empty');
 q('window').textContent='Window: '+(window.name||'empty');
}
paint();
q('write').onclick=()=>{const token=q('value').value;if(!/^QA-[A-Za-z0-9-]+$/.test(token))return;
 document.cookie='wisp_fixture='+token+'; Path=/; SameSite=Strict';
 localStorage.setItem('wisp_fixture',token);sessionStorage.setItem('wisp_fixture',token);window.name=token;
 paint();q('marker').textContent='Wrote: '+token;};
q('popup').onclick=()=>{window.open('about:blank','_blank');q('marker').textContent='Popup requested';};
</script>'''
hits=[]
class Fixture(http.server.BaseHTTPRequestHandler):
 def log_message(self,*_):pass
 def do_GET(self):
  hits.append((self.path,self.headers.get('Cookie','')))
  if self.path!='/index':self.send_error(404);return
  self.send_response(200);self.send_header('Content-Type','text/html; charset=utf-8')
  self.send_header('Content-Length',str(len(HTML)));self.send_header('Cache-Control','no-store')
  self.send_header('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
  self.end_headers();self.wfile.write(HTML)
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Fixture)
threading.Thread(target=server.serve_forever,daemon=True).start()
origin=f'http://127.0.0.1:{server.server_port}'
def s(id,kind,value='',selector='',url=''):return dict(id=id,kind=kind,value=value,selector=selector,url=url)
def plan(name,wrong=False,popup=False):
 token='QA-'+name
 steps=[s('go','navigate',url=origin+'/index'),
        s('cookie-empty','assert:text','Cookie: empty'),s('local-empty','assert:text','Local: empty'),
        s('session-empty','assert:text','Session: empty'),s('window-empty','assert:text','Window: empty'),
        s('fill','fill',token,'#value'),s('write','click',selector='#write'),
        s('cookie-written','assert:text','Cookie: '+token),s('local-written','assert:text','Local: '+token),
        s('session-written','assert:text','Session: '+token),s('window-written','assert:text','Window: '+token),
        s('marker','assert:text','Impossible' if wrong else 'Wrote: '+token),
        s('title','assert:title','Isolation fixture')]
 if popup:
  steps=steps[:-1]+[s('popup','click',selector='#popup'),s('popup-marker','assert:text','Popup requested')]
 return dict(name=name,origin=origin,steps=steps)
def owned_groups(pid):
 alive=[]
 for item in pathlib.Path('/proc').iterdir():
  if not item.name.isdigit():continue
  try:
   row=(item/'stat').read_text().rsplit(')',1)[1].split()
   if int(row[2])==pid and row[0]!='Z':alive.append(int(item.name))
  except (FileNotFoundError,ProcessLookupError,PermissionError):pass
 return alive
def cleanup(run):
 pid=int((run/'owner.pid').read_text());port=int((run/'profile'/'DevToolsActivePort').read_text().splitlines()[0])
 until=time.monotonic()+5
 while time.monotonic()<until and owned_groups(pid):time.sleep(.05)
 assert not owned_groups(pid),owned_groups(pid)
 with socket.socket() as sk:
  sk.settimeout(.3);assert sk.connect_ex(('127.0.0.1',port))!=0
 return {'ownerPid':pid,'port':port,'closed':True}
def run(label,plans,code,fresh=False):
 base=pathlib.Path(tempfile.mkdtemp(prefix=label+'-',dir=root))
 (base/'plans.json').write_text(json.dumps([json.dumps(p,separators=(',',':')) for p in plans]))
 before=len(hits);start=time.monotonic()
 proc=subprocess.run([str(binary),'owned-fresh-proof' if fresh else 'owned-reuse-proof',str(chrome),str(base)],
  env={'PATH':'/usr/bin:/bin','HOME':str(base),'TMPDIR':str(base),'LANG':'C.UTF-8'},
  capture_output=True,text=True,timeout=150)
 elapsed=(time.monotonic()-start)*1000
 (base/'stdout.json').write_text(proc.stdout);(base/'stderr.txt').write_text(proc.stderr)
 result=json.loads(proc.stdout)
 assert proc.returncode==code,(label,proc.returncode,proc.stdout,proc.stderr)
 owned=list(base.glob('wisphelm-*'))
 if code==2:
  assert not owned and len(hits)==before and result['stage']=='invalid_input',result
  return result
 if fresh:
  assert len(owned)==len(plans) and {x['root'] for x in result['reports']}=={x.name for x in owned}
  result['cleanup']=[cleanup(x) for x in owned]
 else:
  assert len(owned)==1 and result['root']==owned[0].name,(owned,result)
  result['cleanup']=cleanup(owned[0])
 result['wallMs']=elapsed;result['base']=str(base)
 result['hits']=hits[before:]
 return result
def preserve(name,r):
 text=json.dumps(r,indent=2)
 (root/(name+'.json')).write_text(text)
 if a.evidence:
  with (a.evidence/(name+'.json')).open('x') as f:f.write(text)
try:
 before=len(hits);bad=plan('same')
 invalid=run('duplicate',[bad,bad],2)
 assert len(hits)==before;preserve('invalid',invalid)
 cases=[plan('first'),plan('wrong',True),plan('after-failure'),plan('last')]
 r=run('isolated',cases,1)
 assert r['stage']=='case_failed' and not r['passed'] and len(r['cases'])==4,r
 assert len({c['contextId'] for c in r['cases']})==len({c['targetId'] for c in r['cases']})==4
 assert all(c['disposed'] for c in r['cases'])
 assert [c['result']['passed'] for c in r['cases']]==[True,False,True,True]
 for i,c in enumerate(r['cases']):
  statuses=[x['status'] for x in c['result']['steps']]
  assert statuses==(['passed']*11+['failed','skipped'] if i==1 else ['passed']*13),c
  if i==1:
   path=pathlib.Path(r['base'])/r['root']/c['result']['screenshot'];raw=path.read_bytes()
   assert raw[:8]==b'\x89PNG\r\n\x1a\n' and struct.unpack('>II',raw[16:24])==(800,600) and path.stat().st_mode&0o777==0o600
   if a.evidence:
    with (a.evidence/'wrong-assertion.png').open('xb') as f:f.write(raw)
  else:assert c['result']['screenshot']==''
 assert [x for x in r['hits'] if x[0]=='/index']==[('/index','')]*4,r['hits']
 preserve('isolation',r)
 print('PASS one browser, four closed contexts/targets, clean cookie/local/session/window-name checks, wrong assertion then two passes; process and port closed',flush=True)
 ok=run('positive',[plan('positive-a'),plan('positive-b'),plan('positive-c')],0)
 assert ok['passed'] and len(ok['cases'])==3 and all(c['disposed'] and c['result']['passed'] for c in ok['cases'])
 assert [x for x in ok['hits'] if x[0]=='/index']==[('/index','')]*3
 preserve('positive',ok)
 print('PASS all-positive batch',flush=True)
 fresh=run('fresh',[plan('fresh-a'),plan('fresh-b')],0,True)
 assert fresh['passed'] and len(fresh['reports'])==2
 records=[c for report in fresh['reports'] for c in report['cases']]
 assert len(records)==2 and all(c['disposed'] and c['result']['passed'] for c in records)
 assert len({c['targetId'] for c in records})==len({c['contextId'] for c in records})==2
 assert [x for x in fresh['hits'] if x[0]=='/index']==[('/index','')]*2
 preserve('fresh',fresh)
 print('PASS fresh mode uses two independently closed browsers and two new contexts',flush=True)
 pop=run('popup',[plan('popup',popup=True),plan('must-not-run')],1)
 assert not pop['passed'] and pop['stage']=='cdp_protocol_error',pop
 assert [x for x in pop['hits'] if x[0]=='/index']==[('/index','')],pop
 preserve('popup',pop)
 print('PASS extra-tab refusal and cleanup, next case not run',flush=True)
 print(json.dumps({'passed':True,'root':str(root),'durableEvidence':str(a.evidence),'storageCases':9,'forbiddenPopupStopped':True,'timingClaim':False}))
finally:server.shutdown();server.server_close()
