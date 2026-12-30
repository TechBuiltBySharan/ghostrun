#!/usr/bin/env python3
"""End-to-end 24-step synthetic registration suites via GhostRun's actual CLI."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from collections import Counter
import http.server
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import xml.etree.ElementTree as ET

from complex_fixture import HTML, plan

p=argparse.ArgumentParser()
p.add_argument("binary",type=Path)
p.add_argument("--wisphelm",type=Path,required=True,help="0.0.4 exact trusted binary")
p.add_argument("--legacy-wisphelm",type=Path,required=True,help="0.0.3 exact trusted binary for version refusal tests")
p.add_argument("--chrome",type=Path,required=True)
p.add_argument("--node",type=Path,default=Path(shutil.which("node")))
p.add_argument("--bridge",type=Path,default=Path(__file__).resolve().parent/"browser/bridge.mjs")
a=p.parse_args()
binary,wisp,legacy,chrome,node,bridge=(x.resolve() for x in (a.binary,a.wisphelm,a.legacy_wisphelm,a.chrome,a.node,a.bridge))
base=Path(tempfile.mkdtemp(prefix="ghostrun-complex-driver-"))
project=base/"project";project.mkdir()
hits=[]
class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        hits.append(self.path)
        if self.path in ("/api-first","/api-last"):
            self.send_response(200);self.send_header("Content-Type","application/json");self.end_headers();self.wfile.write(b'{"ok":true}');return
        if self.path=="/index":
            self.send_response(200);self.send_header("Content-Type","text/html");self.end_headers();self.wfile.write(HTML);return
        self.send_response(404);self.end_headers()
    def log_message(self,*_):pass
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture)
threading.Thread(target=server.serve_forever,daemon=True).start()
origin=f"http://127.0.0.1:{server.server_port}"

def export_flow(name,rows):
    return {"version":"1.0.0","flow":{"name":name,"graph":{"nodes":rows,"edges":[{"source":a["id"],"target":b["id"]} for a,b in zip(rows,rows[1:])]}}}

def ui(name,case):
    normalized=plan(origin,name,case)
    nodes=[]
    for s in normalized["steps"]:
        row={"id":s["id"],"type":"action","action":s["kind"]}
        if s["kind"]=="navigate": row["url"]=s["url"]
        elif s["kind"] in ("fill","click","assert:element"):
            row["selector"]=s["selector"]
            if s["kind"]=="fill":row["value"]=s["value"]
        else:row["value"]=s["value"]
        nodes.append(row)
    return export_flow(normalized["name"],nodes)

def api(name,url):
    return export_flow(name,[
        {"id":"get","type":"action","action":"http:request","method":"GET","url":origin+url},
        {"id":"status","type":"action","action":"assert:response","assertType":"status","expected":200},
        {"id":"json","type":"action","action":"assert:response","assertType":"json:path","path":"$.ok","expected":True}])

def write(name,value):
    (project/name).write_text(json.dumps(value),encoding="utf8")

def invoke(*args,code=0):
    r=subprocess.run([str(binary),*map(str,args)],capture_output=True,text=True,timeout=110)
    assert r.returncode==code,(args,r.returncode,r.stdout,r.stderr)
    return json.loads(r.stdout) if r.stdout.strip() else None

driver_args={
    "playwright":["--playwright-pinned",node,bridge,chrome],
    "wisphelm":["--wisphelm-v0.0.4",wisp,chrome],
}
failure_step={"wrong":15,"timeout":18,"disabled":16}
def own_root(store):
    root=Path((store/"browser-2-wisphelm-root.txt").read_text().strip())
    assert (store/"browser-2-wisphelm-version.txt").read_text().strip()=="0.0.4"
    assert root.parent==Path("/tmp") and root.resolve()==root and root.stat().st_mode&0o777==0o700
    children=list(root.glob("wisphelm-*"));assert len(children)==1
    owned=children[0];profile=owned/"profile"
    assert owned.stat().st_mode&0o777==profile.stat().st_mode&0o777==0o700
    owner=int((owned/"owner.pid").read_text())
    # Check the exact owned process group has no live members, without signalling anything.
    for proc in Path("/proc").iterdir():
        if proc.name.isdigit():
            try:
                fields=(proc/"stat").read_text().rsplit(")",1)[1].split()
                assert int(fields[2])!=owner or fields[0]=="Z",(proc,owner,fields)
            except (FileNotFoundError,PermissionError,ProcessLookupError):pass
    return root

def check(manifest,driver,case,name):
    assert manifest["version"]=="0.0.11"
    report=manifest["report"];expected=case=="pass"
    assert (report["success"],report["total"],report["passed"],report["failed"])==(expected,3,3 if expected else 2,0 if expected else 1)
    run_id=manifest["runId"];store=project/".ghostrun-blood"/"runs"/run_id
    assert json.loads((store/"manifest.json").read_text())==manifest==invoke("show",project,run_id)
    xml=ET.parse(store/"junit.xml").getroot()
    assert (int(xml.attrib["tests"]),int(xml.attrib["failures"]))==(3,int(not expected))
    first,browser,last=report["results"]
    assert first["passed"] and last["passed"]
    assert len(first["steps"])==len(last["steps"])==3
    assert browser["name"]==plan(origin,name,case)["name"] and browser["passed"] is expected
    steps=browser["steps"];assert len(steps)==24
    assert [s["id"] for s in steps]==[s["id"] for s in plan(origin,name,case)["steps"]]
    statuses=[s["status"] for s in steps]
    if expected:
        assert statuses==["passed"]*24 and not browser["screenshot"]
        assert not (store/"browser-2.png").exists()
    else:
        i=failure_step[case]-1
        assert statuses==["passed"]*i+["failed"]+["skipped"]*(23-i),(driver,case,statuses,steps)
        assert steps[i]["error"] and browser["error"]
        assert browser["screenshot"]=="browser-2.png",(driver,case,browser)
        png=store/"browser-2.png";assert png.read_bytes().startswith(b"\x89PNG\r\n\x1a\n") and png.stat().st_mode&0o777==0o600
    root=own_root(store) if driver=="wisphelm" else None
    return run_id,root,statuses

def run(name,case,driver):
    m=invoke("suite:run",project,name,*driver_args[driver],code=0 if case=="pass" else 1)
    return m

def calls(before):
    return [x for x in hits[before:] if x!="/favicon.ico"]

try:
    invoke("init",project)
    write("api-first.json",api("API first","/api-first"));write("api-last.json",api("API last","/api-last"))
    scenarios={"pass":("QA Person","pass"),"wrong":("QA Person","wrong"),"timeout":("QA Person","timeout"),"disabled":("QA Person","disabled"),"concurrent-a":("QA Alpha","pass"),"concurrent-b":("QA Beta","pass")}
    for key,(name,case) in scenarios.items():
        write(key+".json",ui(name,case))
        invoke("suite:create-mixed",project,key,"api:api-first.json",f"browser:{key}.json","api:api-last.json")

    # Fail-closed version match before launching even a first API case.
    before=len(hits)
    invoke("suite:run",project,"pass","--wisphelm-v0.0.4",legacy,chrome,code=2)
    invoke("suite:run",project,"pass","--wisphelm-v0.0.3",wisp,chrome,code=2)
    assert len(hits)==before
    print("PASS old/new driver version refusal before fixture request")

    ids=set();roots=set()
    for key in ("pass","wrong","timeout","disabled"):
        name,case=scenarios[key]
        states=None
        for driver in ("playwright","wisphelm"):
            before=len(hits)
            m=run(key,case,driver)
            run_id,root,statuses=check(m,driver,case,name)
            assert run_id not in ids;ids.add(run_id)
            if root:
                assert root not in roots;roots.add(root)
            assert calls(before)==["/api-first","/index","/api-last"],calls(before)
            if states is None:states=statuses
            else:assert statuses==states
            print(f"PASS actual {driver} complex {case}; run {run_id} ({'24/24 UI steps' if case=='pass' else f'failure step {failure_step[case]}, fail/skip + PNG, final API passed'})")

    # Two independent suites in one project simultaneously; assertions use two
    # names/emails so cross-profile leakage cannot pass. Same origin, no collisions.
    before=len(hits)
    with ThreadPoolExecutor(max_workers=2) as pool:
        concurrently=list(pool.map(lambda key:run(key,"pass","wisphelm"),("concurrent-a","concurrent-b")))
    for key,m in zip(("concurrent-a","concurrent-b"),concurrently):
        run_id,root,_=check(m,"wisphelm","pass",scenarios[key][0])
        assert run_id not in ids and root not in roots;ids.add(run_id);roots.add(root)
    assert Counter(calls(before))==Counter({"/api-first":2,"/index":2,"/api-last":2}),calls(before)
    print("PASS concurrent actual Wisphelm mixed CLI suites with distinct run IDs, private profiles, identities and final API")

    reqs=[{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"complex-fixture","version":"1"}}},
          {"jsonrpc":"2.0","method":"notifications/initialized"},
          {"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"ghostrun_run_suite","arguments":{"name":"pass"}}}]
    proc=subprocess.run([str(binary),"mcp:serve",str(project),*map(str,driver_args["wisphelm"])],input="".join(json.dumps(x)+"\n" for x in reqs),capture_output=True,text=True,timeout=110)
    assert proc.returncode==0,proc.stderr
    responses=[json.loads(x) for x in proc.stdout.splitlines()]
    result=responses[1]["result"];assert not result["isError"] and result["structuredContent"]["success"]
    check(invoke("show",project,result["structuredContent"]["runId"]),"wisphelm","pass","QA Person")
    print("PASS actual MCP v0.0.4 complex mixed suite")
finally:
    server.shutdown();server.server_close()
print("Retained 24-step complex evidence:",base)
