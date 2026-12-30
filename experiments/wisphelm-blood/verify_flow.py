#!/usr/bin/env python3
"""One exact GhostRun seven-step fixture/plan, Wisphelm native + optional reference."""
import argparse
import copy
import http.server
import json
import pathlib
import re
import socket
import struct
import subprocess
import tempfile
import threading
import time

p=argparse.ArgumentParser()
p.add_argument("binary",type=pathlib.Path)
p.add_argument("--chrome",required=True,type=pathlib.Path)
p.add_argument("--reference-node",type=pathlib.Path)
a=p.parse_args()
binary=a.binary.resolve();chrome=a.chrome.resolve()
root=pathlib.Path(tempfile.mkdtemp(prefix="wisphelm-ui-test-",dir="/tmp"))
base=root/"owned";base.mkdir(mode=0o700)
# Byte-for-byte source fixture from GhostRun verify_browser.py @5b388de6ff1c5b8f3e7ff24fe17d3367f4664562.
html=b'''<!doctype html><title>QA fixture</title><label>Name <input id="name"></label><button id="submit" onclick="document.getElementById('result').textContent='Welcome '+document.getElementById('name').value">Submit</button><p id="result"></p>'''
hits=[];other_hits=[]

class Other(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        other_hits.append(self.path);self.send_response(200);self.end_headers();self.wfile.write(b"forbidden")
    def log_message(self,*_):pass

other=http.server.ThreadingHTTPServer(("127.0.0.1",0),Other)
threading.Thread(target=other.serve_forever,daemon=True).start()

class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        hits.append(self.path)
        if self.path=="/redirect":
            self.send_response(302);self.send_header("Location",f"http://127.0.0.1:{other.server_port}/forbidden");self.end_headers();return
        if self.path!="/index":
            self.send_error(404);return
        self.send_response(200);self.send_header("Content-Type","text/html; charset=utf-8")
        self.send_header("Cache-Control","no-store")
        self.send_header("Content-Security-Policy","default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
        self.end_headers();self.wfile.write(html)
    def log_message(self,*_):pass

server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture)
threading.Thread(target=server.serve_forever,daemon=True).start()
origin=f"http://127.0.0.1:{server.server_port}"

def step(id,kind,url="",selector="",value=""):
    return dict(id=id,kind=kind,url=url,selector=selector,value=value)

def plan(wrong=False):
    return {"name":"GhostRun shared browser fixture","origin":origin,"steps":[
        step("go","navigate",url=origin+"/index"),
        step("name","fill",selector="#name",value="QA Person"),
        step("submit","click",selector="#submit"),
        step("text","assert:text",value="Impossible" if wrong else "Welcome QA Person"),
        step("title","assert:title",value="QA fixture"),
        step("url","assert:url",value="/index"),
        step("element","assert:element",selector="#result")
    ]}

def statuses(report,expected,expected_ids):
    assert report["passed"]==(expected in ("pass","literal")),report
    assert [x["id"] for x in report["steps"]]==expected_ids,report
    assert [x["index"] for x in report["steps"]]==list(range(1,len(expected_ids)+1)),report
    want=["passed"]*7 if expected in ("pass","literal") else ["passed"]*3+["failed"]+["skipped"]*3
    if expected=="redirect": want=["failed"]+["skipped"]*6
    assert [x["status"] for x in report["steps"]]==want,report

def check_png(path):
    data=path.read_bytes()
    assert 24<len(data)<=5*1024*1024 and data[:8]==b"\x89PNG\r\n\x1a\n" and data[12:16]==b"IHDR"
    w,h=struct.unpack("!II",data[16:24]);assert (w,h)==(800,600)
    assert path.stat().st_mode&0o777==0o600
    return {"path":str(path),"bytes":len(data),"width":w,"height":h}

def group_members(group):
    live=[]
    for p in pathlib.Path("/proc").iterdir():
        if not p.name.isdigit():continue
        try:
            fields=(p/"stat").read_text().rsplit(")",1)[1].split()
            if int(fields[2])==group and fields[0]!="Z":live.append(int(p.name))
        except (FileNotFoundError,ProcessLookupError,PermissionError):pass
    return live

def cleanup_check(run):
    assert run.stat().st_mode&0o777==0o700 and (run/"profile").stat().st_mode&0o777==0o700
    group=int((run/"owner.pid").read_text())
    eventually=time.monotonic()+4
    while time.monotonic()<eventually and group_members(group):time.sleep(.05)
    assert not group_members(group)
    ready=run/"profile"/"DevToolsActivePort";port=int(ready.read_text().splitlines()[0])
    with socket.socket() as sock:
        sock.settimeout(.3);assert sock.connect_ex(("127.0.0.1",port))!=0

def env():
    return {"PATH":"/usr/bin:/bin","HOME":str(root),"TMPDIR":str(root),"LANG":"C.UTF-8"}

def native(p,code):
    old=set(base.iterdir());start=time.monotonic()
    proc=subprocess.run([str(binary),"owned-flow",str(chrome),str(base),json.dumps(p,separators=(",",":"))],
                        capture_output=True,text=True,env=env(),timeout=35)
    assert proc.returncode==code,(proc.stdout,proc.stderr,proc.returncode)
    result=json.loads(proc.stdout)
    new=set(base.iterdir())-old
    if code==2:
        assert not new and result["stage"]=="invalid_input",result
        return result,0,None
    assert len(new)==1,new
    run=new.pop();cleanup_check(run)
    return result,round((time.monotonic()-start)*1000,1),run

def reference(p,code):
    assert a.reference_node
    run=pathlib.Path(tempfile.mkdtemp(prefix="reference-",dir=root))
    shot=run/"failure.png"
    start=time.monotonic()
    e=env();e["WISPHELM_REFERENCE_CHROME"]=str(chrome)
    bridge=pathlib.Path(__file__).resolve().parent/"reference"/"bridge.mjs"
    proc=subprocess.run([str(a.reference_node.resolve()),str(bridge),json.dumps(p,separators=(",",":")),str(shot)],
                        capture_output=True,text=True,env=e,timeout=35)
    assert proc.returncode==code,(proc.stdout,proc.stderr,proc.returncode)
    report=json.loads(proc.stdout)
    return report,round((time.monotonic()-start)*1000,1),run

try:
    cases=[]
    for title,edit in [
        ("external-url",lambda p:p["steps"][0].update(url="https://example.invalid/")),
        ("other-origin",lambda p:p["steps"][0].update(url=f"http://127.0.0.1:{other.server_port}/index")),
        ("arbitrary-js",lambda p:p["steps"][1].update(kind="evaluate")),
        ("non-id-selector",lambda p:p["steps"][1].update(selector="#name,body")),
        ("duplicate-id",lambda p:p["steps"][1].update(id="go")),
        ("later-navigate",lambda p:p["steps"][1].update(kind="navigate",url=origin+"/index",selector="",value="")),
        ("unknown-field",lambda p:p["steps"][1].update(expression="ignored")),
        ("template",lambda p:p["steps"][1].update(value="{{secret}}")),
        ("empty",lambda p:p.update(steps=[]))
    ]:
        q=plan();edit(q);native(q,2);cases.append(title)
    assert not hits and not other_hits, (hits,other_hits)
    print("PASS invalid plans before profile/browser/network:",cases,flush=True)
    quoted=plan()
    quoted["steps"][1]["value"]='QA "Quote" \\ <tag>'
    quoted["steps"][3]["value"]="Welcome "+quoted["steps"][1]["value"]
    scenarios=[("pass",plan(),0),("literal",quoted,0),("wrong",plan(True),1),("redirect",plan(),1)]
    scenarios[-1][1]["steps"][0]["url"]=origin+"/redirect"
    summary={}
    for label,q,code in scenarios:
        before=len(hits)
        report,wall,run=native(q,code)
        statuses(report,label,[s["id"] for s in q["steps"]])
        screenshot=None
        if label=="wrong":
            assert report["steps"][3]["error"]=="browser_assertion_failed",report
            rel=pathlib.PurePosixPath(report["screenshot"])
            assert len(rel.parts)==2 and rel.parts[0]==run.name and rel.parts[1]=="failure.png"
            screenshot=check_png(base/rel)
        else:
            assert not report["screenshot"] and not (run/"failure.png").exists()
        assert hits[before:].count("/redirect" if label=="redirect" else "/index")==1,hits[before:]
        assert not other_hits,other_hits
        summary[label]={"nativeWallMs":wall,"nativeReport":report,"screenshot":screenshot}
    print(json.dumps({"native":summary},indent=2),flush=True)
    if a.reference_node:
        ref_summary={}
        for label,q,code in scenarios:
            before=len(hits)
            report,wall,run=reference(q,code)
            statuses(report,label,[s["id"] for s in q["steps"]])
            screenshot=None
            if label=="wrong":
                assert report["screenshot"]=="failure.png"
                screenshot=check_png(run/"failure.png")
            else:
                assert not report["screenshot"]
            assert hits[before:].count("/redirect" if label=="redirect" else "/index")==1,hits[before:]
            assert not other_hits,other_hits
            ref_summary[label]={"referenceWallMs":wall,"referenceReport":report,"screenshot":screenshot}
        print(json.dumps({"reference":ref_summary,"semanticParity":True,"bothUsePinnedChromium":True,"speedClaim":False},indent=2),flush=True)
    else:print("Playwright reference not supplied; native evidence only.",flush=True)
    print("Retained fixture evidence:",root,flush=True)
finally:
    server.shutdown();server.server_close();other.shutdown();other.server_close()
