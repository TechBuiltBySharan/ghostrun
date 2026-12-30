#!/usr/bin/env python3
"""Actual native GhostRun CLI -> two browser drivers -> synthetic mixed suite."""
import argparse
import http.server
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import threading
import xml.etree.ElementTree as ET

p = argparse.ArgumentParser()
p.add_argument("binary", type=Path)
p.add_argument("--wisphelm", type=Path, required=True)
p.add_argument("--chrome", type=Path, required=True)
p.add_argument("--node", type=Path, default=Path(shutil.which("node")))
p.add_argument("--bridge", type=Path, default=Path(__file__).resolve().parent/"browser"/"bridge.mjs")
a = p.parse_args()
binary, wisphelm, chrome, node, bridge = (x.resolve() for x in (a.binary,a.wisphelm,a.chrome,a.node,a.bridge))
base = Path(tempfile.mkdtemp(prefix="ghostrun-real-driver-parity-"))
project = base/"project"; project.mkdir()
hits, other_hits = [], []
html = b'''<!doctype html><title>QA fixture</title><label>Name <input id="name"></label><button id="submit" onclick="document.getElementById('result').textContent='Welcome '+document.getElementById('name').value">Submit</button><p id="result"></p>'''


class Other(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        other_hits.append(self.path);self.send_response(200);self.end_headers()
    def log_message(self,*_):pass


other=http.server.ThreadingHTTPServer(("127.0.0.1",0),Other)
threading.Thread(target=other.serve_forever,daemon=True).start()


class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        hits.append(self.path)
        if self.path == "/redirect":
            self.send_response(302);self.send_header("Location",f"http://127.0.0.1:{other.server_port}/forbidden");self.end_headers();return
        if self.path in ("/api-first","/api-last"):
            self.send_response(200);self.send_header("Content-Type","application/json");self.end_headers();self.wfile.write(b'{"ok":true}');return
        self.send_response(200);self.send_header("Content-Type","text/html");self.end_headers();self.wfile.write(html)
    def log_message(self,*_):pass


server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture)
threading.Thread(target=server.serve_forever,daemon=True).start()
origin=f"http://127.0.0.1:{server.server_port}"


def flow(name,steps):
    return {"version":"1.0.0","flow":{"name":name,"graph":{"nodes":steps,"edges":[{"source":a["id"],"target":b["id"]} for a,b in zip(steps,steps[1:])]}}}


def browser(name="Browser good",wrong=False,url="/index"):
    return flow(name,[
        {"id":"go","type":"action","action":"navigate","url":origin+url},
        {"id":"name","type":"action","action":"fill","selector":"#name","value":"QA Person"},
        {"id":"submit","type":"action","action":"click","selector":"#submit"},
        {"id":"text","type":"action","action":"assert:text","value":"Impossible" if wrong else "Welcome QA Person"},
        {"id":"title","type":"action","action":"assert:title","value":"QA fixture"},
        {"id":"url","type":"action","action":"assert:url","value":"/index"},
        {"id":"element","type":"action","action":"assert:element","selector":"#result"}])


def api(name,url):
    return flow(name,[
        {"id":"get","type":"action","action":"http:request","method":"GET","url":origin+url},
        {"id":"status","type":"action","action":"assert:response","assertType":"status","expected":200},
        {"id":"json","type":"action","action":"assert:response","assertType":"json:path","path":"$.ok","expected":True}])


def write(name,data):
    (project/name).write_text(json.dumps(data))


def invoke(*args,code=0):
    result=subprocess.run([str(binary),*map(str,args)],capture_output=True,text=True,timeout=90)
    assert result.returncode==code,(args,result.returncode,result.stdout,result.stderr)
    return json.loads(result.stdout) if result.stdout.strip() else None


def report(manifest,code,driver,scenario,*,expected_steps=True):
    assert manifest["version"]=="0.0.10"
    result=manifest["report"];assert result["success"] is (code==0)
    store=project/".ghostrun-blood"/"runs"/manifest["runId"]
    assert json.loads((store/"manifest.json").read_text())==manifest
    assert invoke("show",project,manifest["runId"])==manifest
    root=ET.parse(store/"junit.xml").getroot()
    assert int(root.attrib["tests"])==result["total"]
    assert int(root.attrib["failures"])==result["failed"]
    if scenario=="good": assert result["passed"]==3 and result["failed"]==0
    if scenario=="wrong":
        assert result["passed"]==2 and result["failed"]==1
        browser_case=result["results"][1]
        assert [s["status"] for s in browser_case["steps"]]==["passed","passed","passed","failed","skipped","skipped","skipped"]
        assert browser_case["screenshot"]=="browser-2.png"
        path=store/"browser-2.png"
        assert path.read_bytes().startswith(b"\x89PNG\r\n\x1a\n")
        assert path.stat().st_mode&0o777==0o600
    if scenario=="redirect":
        assert not result["results"][0]["passed"] and not result["results"][0]["screenshot"]
        assert not (store/"browser-1.png").exists()
    if driver=="wisphelm" and scenario in ("good","wrong","redirect"):
        index=1 if scenario=="redirect" else 2
        own=Path((store/f"browser-{index}-wisphelm-root.txt").read_text().strip())
        assert own.parent==Path("/tmp") and own.stat().st_mode&0o777==0o700
        assert own.resolve()==own
        roots=list(own.glob("wisphelm-*"));assert len(roots)==1
        assert roots[0].stat().st_mode&0o777==0o700 and (roots[0]/"profile").stat().st_mode&0o777==0o700
        owner_pid=int((roots[0]/"owner.pid").read_text().strip())
        # The driver consumed only its own process group. No caller's processes touched.
        # /proc PID reuse is possible, so only count live members of the exact original group.
        for proc in Path("/proc").iterdir():
            if not proc.name.isdigit():continue
            try:
                fields=(proc/"stat").read_text().rsplit(")",1)[1].split()
                assert int(fields[2])!=owner_pid or fields[0]=="Z",(proc,owner_pid,fields)
            except (FileNotFoundError,PermissionError,ProcessLookupError):pass
    return [[s["status"] for s in r["steps"]] for r in result["results"]]


driver_args={
    "playwright":["--playwright-pinned",node,bridge,chrome],
    "wisphelm":["--wisphelm-v0.0.3",wisphelm,chrome],
}
try:
    invoke("init",project)
    write("good.json",browser())
    write("wrong.json",browser("Browser deliberate fail",True))
    write("redirect.json",browser("Cross-origin refusal",url="/redirect"))
    write("api-first.json",api("API first","/api-first"))
    write("api-last.json",api("API last","/api-last"))
    for name,path in (("good","good.json"),("wrong","wrong.json")):
        invoke("suite:create-mixed",project,name,"api:api-first.json",f"browser:{path}","api:api-last.json")
    results={};run_ids=set()
    for name in ("good","good","wrong"):
        for driver,args in driver_args.items():
            before=len(hits);code=0 if name=="good" else 1
            m=invoke("suite:run",project,name,*args,code=code)
            states=report(m,code,driver,name);assert m["runId"] not in run_ids;run_ids.add(m["runId"])
            actual=[x for x in hits[before:] if x!="/favicon.ico"]
            assert actual==["/api-first","/index","/api-last"],actual
            if driver=="playwright":results[name]=states
            else:assert states==results[name],(driver,name,states,results[name])
            print(f"PASS actual {driver} CLI mixed {name}: {m['runId']}")
    for driver,args in driver_args.items():
        before=len(other_hits)
        m=invoke("browser:run",project,*args,"redirect.json",code=1)
        report(m,1,driver,"redirect")
        assert len(other_hits)==before
    print("PASS real drivers refuse cross-origin redirect without a second server hit")

    # Strict Wisphelm preflight rejects unsupported selector/navigation before
    # profile creation or any HTTP even when Playwright supports the action.
    unsupported=browser();unsupported["flow"]["graph"]["nodes"][1]["selector"]="input"
    write("unsupported.json",unsupported);before=len(hits)
    m=invoke("browser:run",project,*driver_args["wisphelm"],"unsupported.json",code=1)
    loc=project/".ghostrun-blood/runs"/m["runId"]
    assert not list(loc.glob("*wisphelm-root.txt")) and len(hits)==before
    print("PASS narrow Wisphelm selector subset refused before profile/request")

    # Exercise strict driver boundary with deliberately bogus, trusted test mocks.
    def fake(name,body,version="0.0.3"):
        path=base/name
        path.write_text("#!/usr/bin/python3\nimport json,sys\nif sys.argv[1]=='--version': print("+repr(version)+");sys.exit(0)\n"+body)
        path.chmod(0o700);return path

    bad_version=fake("bad-version","sys.exit(1)\n","0.0.2")
    before=len(hits)
    invoke("suite:run",project,"good","--wisphelm-v0.0.3",bad_version,chrome,code=2)
    assert len(hits)==before
    fake_prefix="""plan=json.loads(sys.argv[4])
steps=[dict(index=i+1,id=s['id'],action=s['kind'],status='passed' if i<3 else ('failed' if i==3 else 'skipped'),durationMs=1,httpStatus=0,error='' if i<3 else 'failure') for i,s in enumerate(plan['steps'])]
report=dict(name=plan['name'],passed=False,error='failed',durationMs=1,steps=steps,screenshot='')
"""
    duplicate=fake("duplicate",fake_prefix+"print(json.dumps(report).replace('\\\"passed\\\": false','\\\"passed\\\": true,\\\"passed\\\": false'));sys.exit(1)\n")
    unsafe=fake("unsafe",fake_prefix+"report['screenshot']='../../etc/passwd';print(json.dumps(report));sys.exit(1)\n")
    mismatch=fake("mismatch",fake_prefix+"print(json.dumps(report));sys.exit(0)\n")
    for executable,message in ((duplicate,"invalid evidence"),(unsafe,"screenshot evidence invalid"),(mismatch,"status/evidence mismatch")):
        m=invoke("browser:run",project,"--wisphelm-v0.0.3",executable,chrome,"good.json",code=1)
        assert message in m["report"]["results"][0]["error"],m
        assert not (project/".ghostrun-blood/runs"/m["runId"]/"browser-1.png").exists()
    assert len(hits)==before
    print("PASS wrong driver version, duplicate JSON, unsafe screenshot and exit mismatch fail closed")

    # Same registered mixed suite through the fixed MCP startup configuration.
    reqs=[{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"fixture","version":"1"}}},
          {"jsonrpc":"2.0","method":"notifications/initialized"},
          {"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"ghostrun_run_suite","arguments":{"name":"good"}}}]
    for driver,args in driver_args.items():
        proc=subprocess.run([str(binary),"mcp:serve",str(project),*map(str,args)],input="".join(json.dumps(x)+"\n" for x in reqs),capture_output=True,text=True,timeout=90)
        assert proc.returncode==0,proc.stderr
        rows=[json.loads(x) for x in proc.stdout.splitlines()]
        result=rows[1]["result"];assert not result["isError"] and result["structuredContent"]["success"]
        m=invoke("show",project,result["structuredContent"]["runId"]);report(m,0,driver,"good")
    print("PASS actual mixed suite via MCP with both explicit drivers")
finally:
    server.shutdown();server.server_close();other.shutdown();other.server_close()
print("Retained real driver evidence:",base)
