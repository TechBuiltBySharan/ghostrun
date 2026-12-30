#!/usr/bin/env python3
import argparse, json, os, pathlib, subprocess, tempfile, threading, http.server, time, statistics, math, hashlib, platform, xml.etree.ElementTree as ET
import psutil
P=pathlib.Path
p=argparse.ArgumentParser();p.add_argument('--node',required=True);p.add_argument('--ts-cli',required=True);p.add_argument('--blood',required=True);p.add_argument('--bridge',required=True);p.add_argument('--wisp',required=True);p.add_argument('--chrome',required=True);p.add_argument('--rounds',type=int,default=8);p.add_argument('--output',required=True);p.add_argument('--wait-file');a=p.parse_args()
root=P(a.output).resolve();root.mkdir(mode=0o700);os.chmod(root,0o700)
for k in ('node','ts_cli','blood','bridge','wisp','chrome'):
    v=P(getattr(a,k)).resolve();assert v.is_file(),(k,v);setattr(a,k,str(v))
HTML=b'''<!doctype html><title>QA fixture</title><label>Name <input id="name"></label><button id="submit" onclick="document.getElementById('result').textContent='Welcome '+document.getElementById('name').value">Submit</button><p id="result"></p>'''
requests=[];lock=threading.Lock()
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        with lock: requests.append(self.path)
        if self.path in ('/api-first','/api-last'):
            self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(b'{"ok":true}');return
        if self.path=='/index':
            self.send_response(200);self.send_header('Content-Type','text/html');self.end_headers();self.wfile.write(HTML);return
        self.send_response(404);self.end_headers()
    def log_message(self,*_):pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),H);threading.Thread(target=server.serve_forever,daemon=True).start();origin=f'http://127.0.0.1:{server.server_port}'
def flow(name,nodes):return {'version':'1.0.0','flow':{'name':name,'graph':{'nodes':nodes,'edges':[{'source':x['id'],'target':y['id']} for x,y in zip(nodes,nodes[1:])]}}}
def api(name,path):return flow(name,[{'id':'get','type':'action','action':'http:request','method':'GET','url':origin+path},{'id':'status','type':'action','action':'assert:response','assertType':'status','expected':200},{'id':'json','type':'action','action':'assert:response','assertType':'json:path','path':'$.ok','expected':True}])
def browser(name,wrong=False):
    return flow(name,[{'id':'go','type':'action','action':'navigate','url':origin+'/index'},{'id':'name','type':'action','action':'fill','selector':'#name','value':'QA Person'},{'id':'submit','type':'action','action':'click','selector':'#submit'},{'id':'text','type':'action','action':'assert:text','value':'Impossible' if wrong else 'Welcome QA Person'},{'id':'title','type':'action','action':'assert:title','value':'QA fixture'},{'id':'url','type':'action','action':'assert:url','value':'/index'},{'id':'element','type':'action','action':'assert:element','selector':'#result'}])
flows={'first.json':api('API first','/api-first'),'good.json':browser('Browser good'),'wrong.json':browser('Browser wrong',True),'last.json':api('API last','/api-last')}
names={'first.json':'API first','good.json':'Browser good','wrong.json':'Browser wrong','last.json':'API last'}
combos=['TS + Playwright','TS + Wisphelm','Blood + Playwright','Blood + Wisphelm']
projects={};envs={};runargs={}
def setup_invoke(cmd,cwd,env):
    q=subprocess.run(cmd,cwd=cwd,env=env,text=True,capture_output=True,timeout=60)
    if q.returncode!=0:raise RuntimeError((cmd,q.returncode,q.stdout,q.stderr))
    return q.stdout
for i,combo in enumerate(combos):
    d=root/f'project-{i}';d.mkdir(mode=0o700);projects[combo]=d
    home=d/'home';home.mkdir(mode=0o700);cache=home/'cache';cache.mkdir(mode=0o700)
    env={'PATH':f'{P(a.node).parent}:/usr/bin:/bin','HOME':str(home),'USERPROFILE':str(home),'XDG_CACHE_HOME':str(cache),'LANG':'C.UTF-8','GHOSTRUN_QUIET':'1','CI':'true','NO_COLOR':'1'};envs[combo]=env
    for f,data in flows.items():(d/f).write_text(json.dumps(data))
    if combo.startswith('TS'):
        conf=d/'.ghostrun';conf.mkdir();(conf/'config.json').write_text(json.dumps({'version':'1.0','interactionMode':'auto','policies':{'allowAiInCi':'off','allowAutoRepairApply':False,'requireApprovalForFlowMutation':True}}))
        base=[a.node,a.ts_cli]
        for f in flows:setup_invoke(base+['flow:import',str(d/f)],d,env)
        for suite,middle in [('smoke','good.json'),('wrong','wrong.json')]:
            setup_invoke(base+['suite:create',suite],d,env)
            for name in ('first.json',middle,'last.json'):setup_invoke(base+['suite:add',suite,names[name]],d,env)
        flags=['--comparison-playwright',a.chrome] if 'Playwright' in combo else ['--comparison-wisphelm',a.wisp,a.chrome]
        runargs[combo]=lambda suite,base=base,flags=flags:base+['suite:run',suite,'--ci','--no-ai','--output','json','--reporter','junit']+flags
    else:
        base=[a.blood];setup_invoke(base+['init',str(d)],d,env)
        for suite,middle in [('smoke','good.json'),('wrong','wrong.json')]:setup_invoke(base+['suite:create-mixed',str(d),suite,'api:first.json','browser:'+middle,'api:last.json'],d,env)
        flags=['--playwright-pinned',a.node,a.bridge,a.chrome] if 'Playwright' in combo else ['--wisphelm-v0.0.3',a.wisp,a.chrome]
        runargs[combo]=lambda suite,base=base,d=d,flags=flags:base+['suite:run',str(d),suite]+flags
print('SETUP OK',root,flush=True)
raw=[]
def run(combo,suite,phase,roundno):
    cmd=runargs[combo](suite);d=projects[combo];env=envs[combo]
    before=len(requests);t=time.perf_counter();q=subprocess.Popen(cmd,cwd=d,env=env,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    peak=0;max_procs=0;sample_count=0;read_failures=0;stop=threading.Event()
    def monitor():
        nonlocal peak,max_procs,sample_count,read_failures
        try: proc=psutil.Process(q.pid)
        except psutil.NoSuchProcess: return
        known={}
        while not stop.is_set():
            try:
                for child in [proc]+proc.children(recursive=True): known[child.pid]=child
            except psutil.NoSuchProcess: pass
            total=0;count=0
            for item in list(known.values()):
                try:
                    if item.is_running() and item.status()!=psutil.STATUS_ZOMBIE:
                        info=item.memory_full_info();total+=info.pss;count+=1
                except (psutil.NoSuchProcess,psutil.AccessDenied,psutil.ZombieProcess):read_failures+=1
            if count:
                sample_count+=1;peak=max(peak,total);max_procs=max(max_procs,count)
            stop.wait(.05)
    worker=threading.Thread(target=monitor,daemon=True);worker.start()
    try: stdout,stderr=q.communicate(timeout=95)
    finally:stop.set();worker.join(timeout=2)
    q=subprocess.CompletedProcess(cmd,q.returncode,stdout,stderr);elapsed=(time.perf_counter()-t)*1000
    evidence=root/f'{phase}-{roundno}-{combos.index(combo)}';evidence.mkdir();(evidence/'stdout.json').write_text(q.stdout);(evidence/'stderr.txt').write_text(q.stderr)
    expected=suite=='smoke';assert q.returncode==int(not expected),(combo,q.returncode,q.stderr,q.stdout)
    result=json.loads(q.stdout);report=result if combo.startswith('TS') else result['report'];assert (report['success'],report['total'],report['passed'],report['failed'])==(expected,3,3 if expected else 2,0 if expected else 1),(combo,report)
    rs=report['results'];assert [r['name'] for r in rs]==['API first','Browser good' if expected else 'Browser wrong','API last'];assert [r['passed'] for r in rs]==[True,expected,True]
    if combo.startswith('TS'):
        jid=P(result['junitPath']);jid=jid if jid.is_absolute() else d/jid
        # Raw step evidence and status in actual runner, not a wrapper synthetic verdict.
        m=d/'.ghostrun'/'runs'/rs[1]['runId'];assert (m/'manifest.json').is_file(),m
        assert json.loads((m/'manifest.json').read_text())['status']==('passed' if expected else 'failed')
    else:
        jid=d/'.ghostrun-blood'/'runs'/result['runId']/'junit.xml'
        assert [s['status'] for s in rs[1]['steps']]==(['passed']*7 if expected else ['passed']*3+['failed']+['skipped']*3)
    j=ET.parse(jid).getroot();assert (int(j.attrib['tests']),int(j.attrib['failures']))==(3,0 if expected else 1)
    hits=requests[before:];assert [x for x in hits if x!='/favicon.ico']==['/api-first','/index','/api-last'],(combo,hits)
    record={'combo':combo,'suite':suite,'phase':phase,'round':roundno,'wall_ms':round(elapsed,3),'exit':q.returncode,'hits':hits,'junit':str(jid),'evidence':str(evidence),'sampled_peak_tree_pss_mib':round(peak/1048576,2),'sample_count':sample_count,'max_live_processes':max_procs,'pss_read_races':read_failures};raw.append(record);print(json.dumps(record),flush=True)
    (root/'samples.json').write_text(json.dumps(raw,indent=2))
try:
    if a.wait_file:
        print('Waiting for exclusive timing start',flush=True)
        deadline=time.monotonic()+600
        while not P(a.wait_file).exists():
            if time.monotonic()>deadline: raise TimeoutError('Timed out waiting for benchmark start')
            time.sleep(1)
    for c in combos:run(c,'smoke','warmup',0)
    for r in range(a.rounds):
        for c in combos[r%4:]+combos[:r%4]:run(c,'smoke','measure',r+1)
    # Negatives have already been checked by the uninstrumented timing harness.
    summary={}
    for c in combos:
        v=[s['wall_ms'] for s in raw if s['combo']==c and s['phase']=='measure'];summary[c]={'n':len(v),'median_ms':round(statistics.median(v),1),'min_ms':round(min(v),1),'max_ms':round(max(v),1),'p95_nearest_rank_ms':round(sorted(v)[math.ceil(.95*len(v))-1],1),'sampled_peak_tree_pss_mib_median':round(statistics.median(s['sampled_peak_tree_pss_mib'] for s in raw if s['combo']==c and s['phase']=='measure'),1),'sampled_peak_tree_pss_mib_range':[min(s['sampled_peak_tree_pss_mib'] for s in raw if s['combo']==c and s['phase']=='measure'),max(s['sampled_peak_tree_pss_mib'] for s in raw if s['combo']==c and s['phase']=='measure')]}
    metadata={'system':platform.platform(),'machine':platform.machine(),'cpu_count':os.cpu_count(),'chrome':subprocess.check_output([a.chrome,'--version'],text=True).strip(),'node':subprocess.check_output([a.node,'--version'],text=True).strip(),'blood':subprocess.check_output([a.blood,'--version'],text=True).strip(),'wisp':subprocess.check_output([a.wisp,'--version'],text=True).strip(),'fixture_sha256':hashlib.sha256(HTML).hexdigest(),'summary':summary,'method':'one unmeasured warmup for each combination; sequential order-rotating fully fresh CLI process, existing disposable project, actual browser launched and closed, API-browser-API and JSON/JUnit, process start-to-exit wall; instrumented memory pass only: 50ms observed process-tree PSS sampling, not true instantaneous peak; reparented observed processes retained; may miss short-lived processes; timings perturbed by sampling; no generalized winner'}
    (root/'summary.json').write_text(json.dumps(metadata,indent=2));print(json.dumps(metadata,indent=2),flush=True)
finally:server.shutdown();server.server_close()
