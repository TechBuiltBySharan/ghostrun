#!/usr/bin/env python3
"""Throughput of 100 distinct real seven-step UI flows per runner/driver combination.

All browser cases use a new browser, no pooling, same checked synthetic fixture and
same pinned Chromium. Setup excluded; timed user-facing suite:run invocation ends
only after JSON/JUnit/report writes. No credentials, real traffic, or external calls.
"""
import argparse
from collections import Counter
import hashlib
import http.server
import json
import os
from pathlib import Path
import platform
import statistics
import subprocess
import threading
import time
import xml.etree.ElementTree as ET

parser=argparse.ArgumentParser(description=__doc__)
for arg in ("node","ts-cli","blood","bridge","wisp","chrome","seed","output"):
    parser.add_argument("--"+arg,required=True)
parser.add_argument("--batch-size",type=int,choices=(25,50,100),default=100)
parser.add_argument("--preflight-only",action="store_true")
parser.add_argument("--wait-file")
a=parser.parse_args()
for name in ("node","ts_cli","blood","bridge","wisp","chrome","seed"):
    path=Path(getattr(a,name)).resolve();assert path.is_file(),name
    setattr(a,name,str(path))
root=Path(a.output).resolve();root.mkdir(mode=0o700)
HTML=b'''<!doctype html><title>QA fixture</title><label>Name <input id="name"></label><button id="submit" onclick="document.getElementById('result').textContent='Welcome '+document.getElementById('name').value">Submit</button><p id="result"></p>'''
ACTIONS=["navigate","fill","click","assert:text","assert:title","assert:url","assert:element"]
hits=[]; lock=threading.Lock()
class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        with lock:hits.append(self.path)
        if self.path=="/index":
            self.send_response(200);self.send_header("Content-Type","text/html; charset=utf-8");self.send_header("Content-Length",str(len(HTML)));self.send_header("Cache-Control","no-store");self.end_headers();self.wfile.write(HTML);return
        self.send_response(404);self.end_headers()
    def log_message(self,*_):pass
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture)
threading.Thread(target=server.serve_forever,daemon=True).start()
origin=f"http://127.0.0.1:{server.server_port}"

def case_name(i):return f"Batch case {i:03}"
def filename(i):return f"case-{i:03}.json"
def case_flow(i):
    identity=f"QA Person {i:03}"
    nodes=[
        {"id":"go","type":"action","action":"navigate","url":origin+"/index"},
        {"id":"name","type":"action","action":"fill","selector":"#name","value":identity},
        {"id":"submit","type":"action","action":"click","selector":"#submit"},
        {"id":"text","type":"action","action":"assert:text","value":"Welcome "+identity},
        {"id":"title","type":"action","action":"assert:title","value":"QA fixture"},
        {"id":"url","type":"action","action":"assert:url","value":"/index"},
        {"id":"element","type":"action","action":"assert:element","selector":"#result"}]
    # Unique step IDs in addition to distinct case names and distinct flow/files.
    for n in nodes:n["id"]=f"case{i:03}-"+n["id"]
    return {"version":"1.0.0","flow":{"name":case_name(i),"graph":{"nodes":nodes,"edges":[{"source":x["id"],"target":y["id"]} for x,y in zip(nodes,nodes[1:])]}}}

combos=["Regular + Playwright","Blood + Wisphelm","Regular + Wisphelm","Blood + Playwright"]
suites={"preflight10":list(range(1,11))}
for offset in range(0,100,a.batch_size):
    suites[f"batch{offset+1:03}"]=list(range(offset+1,offset+a.batch_size+1))
def setup_invoke(cmd,cwd,env):
    proc=subprocess.run(cmd,cwd=cwd,env=env,capture_output=True,text=True,timeout=120)
    if proc.returncode!=0:raise RuntimeError((cmd,proc.returncode,proc.stdout[-2000:],proc.stderr[-2000:]))
    return proc.stdout

projects={};envs={};runargs={}
# Compile the seed helper once using the same checkout's pinned esbuild.
# It invokes the real DatabaseManager directly, without a tsx IPC server,
# and is not included in any recorded suite duration.
regular_checkout=Path(a.ts_cli).parent
seed_binary=root/"seed_batch.cjs"
build_seed=subprocess.run([str(regular_checkout/"node_modules/.bin/esbuild"),a.seed,"--bundle","--platform=node","--format=cjs","--packages=external",f"--outfile={seed_binary}"],
    cwd=regular_checkout,env={"PATH":f"{Path(a.node).parent}:/usr/bin:/bin","HOME":str(root),"LANG":"C.UTF-8"},
    capture_output=True,text=True,timeout=60)
assert build_seed.returncode==0,build_seed.stderr
assert seed_binary.is_file()
def init_combo(combo):
    d=root/f"project-{combos.index(combo)}";d.mkdir(mode=0o700)
    home=d/"home";home.mkdir(mode=0o700);cache=home/"cache";cache.mkdir(mode=0o700)
    env={"PATH":f"{Path(a.node).parent}:/usr/bin:/bin","HOME":str(home),"USERPROFILE":str(home),"XDG_CACHE_HOME":str(cache),"LANG":"C.UTF-8","GHOSTRUN_QUIET":"1","CI":"true","NO_COLOR":"1"}
    projects[combo]=d;envs[combo]=env
    for i in range(1,101):(d/filename(i)).write_text(json.dumps(case_flow(i)),encoding="utf8")
    if combo.startswith("Regular"):
        dot=d/".ghostrun";dot.mkdir(mode=0o700);(dot/"config.json").write_text(json.dumps({"version":"1.0","interactionMode":"auto","policies":{"allowAiInCi":"off","allowAutoRepairApply":False,"requireApprovalForFlowMutation":True}}))
        seedplan=d/"seed.json";seedplan.write_text(json.dumps({"files":[filename(i) for i in range(1,101)],"suites":[{"name":name,"files":[filename(i) for i in members]} for name,members in suites.items()]}))
        seed_env=dict(env,NODE_PATH=str(regular_checkout/"node_modules"))
        proof=json.loads(setup_invoke([a.node,str(seed_binary),str(d),str(seedplan)],d,seed_env))
        assert proof["flows"]==100 and proof["suites"]==[{"name":name,"count":len(members)} for name,members in suites.items()]
        base=[a.node,a.ts_cli];flags=["--comparison-playwright",a.chrome] if "Playwright" in combo else ["--comparison-wisphelm-v0.0.4",a.wisp,a.chrome]
        runargs[combo]=lambda suite,base=base,flags=flags:base+["suite:run",suite,"--ci","--no-ai","--output","json","--reporter","junit"]+flags
    else:
        base=[a.blood];setup_invoke(base+["init",str(d)],d,env)
        for suite,members in suites.items():
            manifest=json.loads(setup_invoke(base+["suite:create-mixed",str(d),suite]+["browser:"+filename(i) for i in members],d,env))
            assert len(manifest["cases"])==len(members)
        flags=["--playwright-pinned",a.node,a.bridge,a.chrome] if "Playwright" in combo else ["--wisphelm-v0.0.4",a.wisp,a.chrome]
        runargs[combo]=lambda suite,base=base,d=d,flags=flags:base+["suite:run",str(d),suite]+flags

def sha(data):return hashlib.sha256(data).hexdigest()
def file_hash(path):
    h=hashlib.sha256()
    with open(path,"rb") as f:
        for block in iter(lambda:f.read(1024*1024),b""):h.update(block)
    return h.hexdigest()
def private_roots(combo):
    if combo=="Regular + Wisphelm":return set(Path("/tmp").glob("ghostrun-comparison-*"))
    if combo=="Blood + Wisphelm":return set(Path("/tmp").glob("ghostrun-blood-wisphelm-*"))
    return set()
def metadata():
    return {"method":"Same 100 distinct seven-step synthetic UI flows, no reused browser or parallel cases, actual CLI suite:run process start-to-exit; 10-case preflight excluded; setup and verification excluded; disk caches not cleared; no memory ranking",
        "system":platform.platform(),"architecture":platform.machine(),"cpu_count":os.cpu_count(),
        "node":subprocess.check_output([a.node,"--version"],text=True).strip(),
        "chrome":subprocess.check_output([a.chrome,"--version"],text=True).strip(),
        "blood":subprocess.check_output([a.blood,"--version"],text=True).strip(),
        "wisphelm":subprocess.check_output([a.wisp,"--version"],text=True).strip(),
        "playwright":"1.61.1","viewport":[800,600],"device_scale_factor":1,"sandbox":True,
        "fixture_sha256":sha(HTML),
        "sources":{"regular":"1888ac28d87a58bd23466c8a0eeb46801a0146c5","regular_checkout":"f1656b59f6da2d3d4f5290d3533472c4dcf505e9","blood":"4a272ac0f6198600ac483a87fa486c7caf8c9329","wisphelm":"1e2e88eb08fab282e7a67a47487fe7d18f6fdbc9"},
        "built_sha256":{"regular":file_hash(a.ts_cli),"blood":file_hash(a.blood),"wisphelm":file_hash(a.wisp),"chrome":file_hash(a.chrome)},
        "batch_size":a.batch_size,"preflight_size":10}
report={"metadata":metadata(),"trials":[],"summary":{},"complete":False}
def persist():
    # The output root is exclusively ours; write new numbered checkpoints plus
    # final file only at completion. Retain all raw runner evidence separately.
    n=len(report["trials"])
    with (root/f"checkpoint-{n:02}.json").open("x",encoding="utf8") as out:json.dump(report,out,indent=2)

def run_combo(combo,suite,phase):
    members=suites[suite];expected_n=len(members);d=projects[combo];env=envs[combo];args=runargs[combo](suite)
    before=len(hits);roots_before=private_roots(combo)
    print(f"START {phase} {combo} {suite} {expected_n} cases",flush=True)
    load_start=os.getloadavg()
    start=time.perf_counter_ns()
    proc=subprocess.run(args,cwd=d,env=env,text=True,capture_output=True,timeout=1200)
    wall_ns=time.perf_counter_ns()-start
    load_end=os.getloadavg()
    logs=root/f"{phase}-{suite}-{combos.index(combo)}";logs.mkdir()
    (logs/"stdout.json").write_text(proc.stdout);(logs/"stderr.txt").write_text(proc.stderr)
    assert proc.returncode==0,(combo,suite,proc.returncode,proc.stdout[-2000:],proc.stderr[-2000:])
    parsed=json.loads(proc.stdout)
    data=parsed if combo.startswith("Regular") else parsed["report"]
    assert (data["success"],data["total"],data["passed"],data["failed"])==(True,expected_n,expected_n,0),(combo,suite,data["total"],data["passed"],data["failed"])
    assert [x["name"] for x in data["results"]]==[case_name(i) for i in members]
    assert len(set(x["name"] for x in data["results"]))==expected_n
    actual_cases=[];seen=set();verified_profiles=[]
    if combo.startswith("Regular"):
        junit=Path(parsed["junitPath"]);junit=junit if junit.is_absolute() else d/junit
        suite_run=parsed["suiteRunId"]
        for i,case in zip(members,data["results"]):
            ident=case["runId"];assert isinstance(ident,str) and ident and ident not in seen;seen.add(ident)
            folder=d/".ghostrun"/"runs"/ident
            manifest=json.loads((folder/"manifest.json").read_text())
            assert manifest["status"]=="passed" and manifest["flowName"]==case_name(i)
            assert manifest["ci"] and manifest["comparison"]["driver"]==("playwright-pinned" if "Playwright" in combo else "wisphelm-v0.0.4")
            steps=[json.loads(line) for line in (folder/"steps.jsonl").read_text().splitlines()]
            assert [s["stepNumber"] for s in steps]==list(range(1,8))
            assert [s["action"] for s in steps]==ACTIONS and [s["status"] for s in steps]==["passed"]*7
            assert not manifest["artifacts"]["screenshots"]
            actual_cases.append({"name":case["name"],"run_id":ident,"passed":case["passed"],"duration_ms":case["duration"],"steps":[{"action":s["action"],"status":s["status"],"duration_ms":s["duration"]} for s in steps]})
    else:
        suite_run=parsed["runId"];folder=d/".ghostrun-blood"/"runs"/suite_run
        assert (folder/"complete").is_file() and json.loads((folder/"manifest.json").read_text())==parsed and parsed["version"]=="0.0.11"
        junit=folder/"junit.xml"
        for index,(i,case) in enumerate(zip(members,data["results"]),1):
            steps=case["steps"];assert [s["index"] for s in steps]==list(range(1,8))
            assert [s["id"] for s in steps]==[x["id"] for x in case_flow(i)["flow"]["graph"]["nodes"]]
            assert [s["action"] for s in steps]==ACTIONS and [s["status"] for s in steps]==["passed"]*7 and not case["screenshot"]
            if combo=="Blood + Wisphelm":
                marker=folder/f"browser-{index}-wisphelm-root.txt"
                owned=Path(marker.read_text().strip());verified_profiles.append(owned)
                assert (folder/f"browser-{index}-wisphelm-version.txt").read_text().strip()=="0.0.4"
            actual_cases.append({"name":case["name"],"passed":case["passed"],"duration_ms":case["durationMs"],"steps":[{"id":s["id"],"action":s["action"],"status":s["status"],"duration_ms":s["durationMs"]} for s in steps]})
    j=ET.parse(junit).getroot();cases=j.findall(".//testcase")
    assert int(j.attrib["tests"])==expected_n and int(j.attrib["failures"])==0 and len(cases)==expected_n
    assert not j.findall(".//failure") and not j.findall(".//skipped")
    assert [case.attrib["name"] for case in cases]==[case_name(i) for i in members]
    observed=hits[before:];counts=Counter(observed)
    assert counts["/index"]==expected_n and not set(counts)-{"/index","/favicon.ico"},(combo,suite,dict(counts))
    profile_count=None
    if "Wisphelm" in combo:
        new_roots=private_roots(combo)-roots_before
        assert len(new_roots)==expected_n,(combo,len(new_roots),expected_n)
        if verified_profiles:assert set(verified_profiles)==new_roots
        profiles=set()
        for owned in new_roots:
            assert owned.resolve()==owned and owned.stat().st_mode&0o777==0o700
            paths=list(owned.glob("wisphelm-*/profile"));assert len(paths)==1,(combo,owned)
            profile=paths[0];assert profile.stat().st_mode&0o777==0o700
            profiles.add(profile)
        assert len(profiles)==expected_n
        profile_count=len(profiles)
    elapsed=wall_ns/1e9
    trial={"combo":combo,"phase":phase,"suite":suite,"suite_run_id":suite_run,"order":len(report["trials"])+1,"wall_s":round(elapsed,6),
        "cases_per_s":round(expected_n/elapsed,6),"case_count":expected_n,"passed":expected_n,"failed":0,"skipped_steps":0,
        "step_count":expected_n*7,"http_counts":dict(counts),"junit_cases":len(cases),"junit_sha256":file_hash(junit),
        "independent_wisphelm_profiles_verified":profile_count,"process_exit":proc.returncode,"host_load_start":load_start,"host_load_end":load_end,
        "cases":actual_cases}
    report["trials"].append(trial);persist()
    print(json.dumps({k:v for k,v in trial.items() if k!="cases"}),flush=True)

try:
    for combo in combos:init_combo(combo)
    print("SETUP COMPLETE",root,flush=True)
    if a.wait_file:
        deadline=time.monotonic()+900
        while not Path(a.wait_file).exists():
            if time.monotonic()>deadline:raise TimeoutError("No exclusive start marker")
            time.sleep(1)
    for combo in combos:run_combo(combo,"preflight10","preflight")
    if not a.preflight_only:
        batches=[name for name in suites if name!="preflight10"]
        for index,suite in enumerate(batches):
            order=combos[index%4:]+combos[:index%4]
            for combo in order:run_combo(combo,suite,"measure")
        for combo in combos:
            trials=[x for x in report["trials"] if x["phase"]=="measure" and x["combo"]==combo]
            total=sum(x["case_count"] for x in trials);wall=sum(x["wall_s"] for x in trials)
            assert total==100 and all(x["passed"]==x["case_count"] for x in trials)
            assert len(set(c["name"] for x in trials for c in x["cases"]))==100
            report["summary"][combo]={"cases":total,"steps":total*7,"passed":total,"failed":0,"wall_s":round(wall,3),"cases_per_s":round(total/wall,3),"mean_ms_per_case":round(wall*1000/total,3),"timed_cli_invocations":len(trials)}
        report["complete"]=True
    with (root/"batch-results.json").open("x",encoding="utf8") as out:json.dump(report,out,indent=2)
    print("RESULT",json.dumps(report["summary"]),flush=True)
finally:
    server.shutdown();server.server_close()
