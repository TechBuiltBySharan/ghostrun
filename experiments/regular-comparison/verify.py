#!/usr/bin/env python3
"""Synthetic CLI functional proof; intentionally no performance ranking."""
import argparse, http.server, json, os, pathlib, struct, subprocess, tempfile, threading
import xml.etree.ElementTree as ET
from collections import Counter

HTML=b'''<!doctype html><title>QA fixture</title><label>Name <input id="name"></label><button id="submit" onclick="document.getElementById('result').textContent='Welcome '+document.getElementById('name').value">Submit</button><p id="result"></p>'''
p=argparse.ArgumentParser()
for x in ("node","cli","chrome","wisphelm"): p.add_argument("--"+x,required=True)
args=p.parse_args()
root=pathlib.Path(tempfile.mkdtemp(prefix="ghostrun-regular-proof-",dir="/tmp"))
home=root/"home"; home.mkdir(mode=0o700)
project=root/"project"; project.mkdir(mode=0o700)
logs=root/"logs"; logs.mkdir(mode=0o700)
dot=project/".ghostrun"; dot.mkdir(mode=0o700)
(dot/"config.json").write_text(json.dumps({"version":"1.0","policies":{"allowAiInCi":"off"}}))
env={"PATH":"/usr/bin:/bin","HOME":str(home),"TMPDIR":str(root),"LANG":"C.UTF-8","GHOSTRUN_QUIET":"1"}
hits=Counter(); other_hits=Counter()
class Forbidden(http.server.BaseHTTPRequestHandler):
    def log_message(self,*a): pass
    def do_GET(self):
        other_hits[self.path]+=1; self.send_response(418); self.end_headers()
class Fixture(http.server.BaseHTTPRequestHandler):
    def log_message(self,*a): pass
    def do_GET(self):
        hits[self.path]+=1
        if self.path=="/redirect":
            self.send_response(302); self.send_header("Location",f"http://127.0.0.1:{other.server_port}/forbidden"); self.end_headers(); return
        if self.path=="/index":
            body=HTML; ct="text/html; charset=utf-8"
        elif self.path in ("/api-first","/api-last","/api-fail"):
            body=b'{"ok":true}'; ct="application/json"
        else: self.send_response(404); self.end_headers(); return
        self.send_response(200); self.send_header("Content-Type",ct); self.send_header("Content-Length",str(len(body))); self.send_header("Cache-Control","no-store")
        self.send_header("Content-Security-Policy","default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
        self.end_headers(); self.wfile.write(body)
other=http.server.ThreadingHTTPServer(("127.0.0.1",0),Forbidden)
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture)
for s in (other,server): threading.Thread(target=s.serve_forever,daemon=True).start()
origin=f"http://127.0.0.1:{server.server_port}"
def cli(label,*cmd,expected=0):
    r=subprocess.run([args.node,args.cli,*cmd],cwd=project,env=env,capture_output=True,text=True,timeout=100)
    (logs/(label+".stdout")).write_text(r.stdout); (logs/(label+".stderr")).write_text(r.stderr)
    if r.returncode!=expected: raise AssertionError((label,r.returncode,expected,r.stdout[-2000:],r.stderr[-2000:]))
    return r.stdout
def n(id,action,**kw): return dict(id=id,type="action",action=action,**kw)
def api(leaf,wrong=False):
    return [n("get","http:request",method="GET",url=origin+leaf),n("status","assert:response",assertType="status",expected=500 if wrong else 200),n("json","assert:response",assertType="json:path",path="$.ok",expected=True)]
def ui(wrong=False,redirect=False):
    return [n("go","navigate",url=origin+("/redirect" if redirect else "/index")),n("name","fill",selector="#name",value="QA Person"),n("submit","click",selector="#submit"),n("text","assert:text",value="Impossible" if wrong else "Welcome QA Person"),n("title","assert:title",value="QA fixture"),n("url","assert:url",value="/index"),n("element","assert:element",selector="#result")]
flows={"first":api("/api-first"),"ui-good":ui(),"last":api("/api-last"),"ui-wrong":ui(True),"api-wrong":api("/api-fail",True),"ui-redirect":ui(redirect=True),"invalid":ui()}
flows["invalid"][1]["action"]="evaluate"
suites={"smoke":["first","ui-good","last"],"bad-browser":["first","ui-wrong","last"],"bad-api":["api-wrong","ui-good"],"redirect":["ui-redirect"],"invalid":["invalid"]}
print("Proof root:",root,flush=True)
try:
    for name,nodes in flows.items():
        f=root/(name+".json")
        f.write_text(json.dumps({"version":"1.0.0","flow":{"name":name,"graph":{"nodes":nodes,"edges":[]}}}))
        cli("import-"+name,"flow:import",str(f))
    for name,members in suites.items():
        cli("create-"+name,"suite:create",name)
        for member in members: cli("add-"+name+"-"+member,"suite:add",name,member)
    for driver,flag in (("playwright",["--comparison-playwright",args.chrome]),("wisphelm",["--comparison-wisphelm",args.wisphelm,args.chrome])):
        for suite,members in suites.items():
            ok=suite=="smoke"
            before=hits.copy()
            result=json.loads(cli(driver+"-"+suite,"suite:run",suite,"--ci","--no-ai","--output","json","--reporter","junit",*flag,expected=0 if ok else 1))
            assert result["success"]==ok and result["total"]==len(members),(driver,suite,result)
            junit=pathlib.Path(result["junitPath"]); junit=junit if junit.is_absolute() else project/junit
            xml=ET.parse(junit); failures=xml.findall(".//failure"); testcases=xml.findall(".//testcase")
            assert len(testcases)==len(members) and len(failures)==(0 if ok else 1),(driver,suite,result)
            for member,item in zip(members,result["results"]):
                assert item["name"]==member
                expected=member in ("first","last","ui-good")
                assert item["passed"]==expected,(driver,suite,item)
                if member=="invalid": assert item["runId"] is None; continue
                folder=dot/"runs"/item["runId"]
                m=json.loads((folder/"manifest.json").read_text())
                steps=[json.loads(line) for line in (folder/"steps.jsonl").read_text().splitlines()]
                statuses=[x["status"] for x in steps]
                target=(["passed"]*len(flows[member]) if expected else
                        ["passed"]*3+["failed"]+["skipped"]*3 if member=="ui-wrong" else
                        ["passed","failed","skipped"] if member=="api-wrong" else
                        ["failed"]+["skipped"]*6)
                assert statuses==target,(driver,member,statuses,target,m)
                images=list((folder/"screenshots").glob("*.png"))
                if member=="ui-wrong":
                    assert len(images)==1,(driver,member,images)
                    raw=images[0].read_bytes()
                    assert raw[:8]==b"\x89PNG\r\n\x1a\n" and raw[12:16]==b"IHDR" and struct.unpack(">II",raw[16:24])==(800,600)
                    print(driver,"failure PNG",images[0],flush=True)
                elif expected or member=="api-wrong": assert not images,(driver,member,images)
            if suite=="invalid": assert before==hits
            if suite=="bad-browser": assert hits["/api-last"]==before["/api-last"]+1
            assert not other_hits,other_hits
            print(driver,suite,"PASS",flush=True)
        before=hits.copy()
        cli(driver+"-refuse","suite:run","smoke","--ci","--no-ai","--output","json","--reporter","junit",*flag,"--profile","fake",expected=1)
        assert before==hits and not other_hits
    print(json.dumps({"passed":True,"hits":dict(hits),"forbiddenHits":dict(other_hits),"root":str(root)}),flush=True)
finally:
    server.shutdown(); other.shutdown(); server.server_close(); other.server_close()
