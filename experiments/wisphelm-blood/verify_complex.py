#!/usr/bin/env python3
"""Complex typed UI, negative, repetition/concurrency and process isolation proof."""
import argparse, concurrent.futures, http.server, json, pathlib, socket, struct, subprocess, tempfile, threading, time
from collections import Counter
from complex_fixture import HTML, plan
p=argparse.ArgumentParser()
p.add_argument("binary",type=pathlib.Path)
p.add_argument("--chrome",required=True,type=pathlib.Path)
p.add_argument("--reference-node",required=True,type=pathlib.Path)
p.add_argument("--reference-bridge",type=pathlib.Path,default=pathlib.Path(__file__).parent/"reference"/"bridge.mjs")
p.add_argument("--baseline",action="store_true")
p.add_argument("--parallel",type=int,default=4,choices=(4,8))
a=p.parse_args()
root=pathlib.Path(tempfile.mkdtemp(prefix="wisphelm-complex-",dir="/tmp"))
hits=Counter();lock=threading.Lock()
class Forbidden(http.server.BaseHTTPRequestHandler):
    def log_message(self,*_): pass
    def do_GET(self):
        with lock: hits["forbidden"]+=1
        self.send_response(418);self.end_headers()
other=http.server.ThreadingHTTPServer(("127.0.0.1",0),Forbidden)
class Fixture(http.server.BaseHTTPRequestHandler):
    def log_message(self,*_): pass
    def do_GET(self):
        with lock: hits[self.path]+=1
        if self.path=="/redirect":
            self.send_response(302);self.send_header("Location",f"http://127.0.0.1:{other.server_port}/forbidden");self.end_headers();return
        if self.path!="/index":self.send_error(404);return
        self.send_response(200);self.send_header("Content-Type","text/html; charset=utf-8");self.send_header("Content-Length",str(len(HTML)));self.send_header("Cache-Control","no-store")
        self.send_header("Content-Security-Policy","default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
        self.end_headers();self.wfile.write(HTML)
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture)
for s in (server,other):threading.Thread(target=s.serve_forever,daemon=True).start()
origin=f"http://127.0.0.1:{server.server_port}"
def members(group):
    live=[]
    for item in pathlib.Path("/proc").iterdir():
        if not item.name.isdigit():continue
        try:
            fields=(item/"stat").read_text().rsplit(")",1)[1].split()
            if int(fields[2])==group and fields[0]!="Z":live.append(int(item.name))
        except (FileNotFoundError,ProcessLookupError,PermissionError):pass
    return live
def cleanup(run):
    pid=int((run/"owner.pid").read_text())
    deadline=time.monotonic()+5
    while time.monotonic()<deadline and members(pid):time.sleep(.05)
    assert not members(pid),(run,members(pid))
    port=int((run/"profile"/"DevToolsActivePort").read_text().splitlines()[0])
    with socket.socket() as sock:
        sock.settimeout(.3); assert sock.connect_ex(("127.0.0.1",port))!=0,(run,port)
    assert run.stat().st_mode&0o777==0o700 and (run/"profile").stat().st_mode&0o777==0o700
    return {"pid":pid,"port":port,"stopped":True}
def png(path):
    b=path.read_bytes();assert 24<len(b)<=5*1024*1024 and b[:8]==b"\x89PNG\r\n\x1a\n" and b[12:16]==b"IHDR" and struct.unpack("!II",b[16:24])==(800,600)
    assert path.stat().st_mode&0o777==0o600
    return {"path":str(path),"bytes":len(b)}
def run(engine,tag,case,expected_failed=None):
    # Every invocation has unique literal attendee name; any stale prior DOM state
    # causes its named confirmation assertion, one-receipt assertion, or counts to fail.
    name="QA "+tag
    q=plan(origin,name,case)
    work=pathlib.Path(tempfile.mkdtemp(prefix=engine+"-"+tag+"-",dir=root))
    e={"PATH":"/usr/bin:/bin","HOME":str(work),"TMPDIR":str(work),"LANG":"C.UTF-8"}
    raw=json.dumps(q,separators=(",",":"));shot=work/"failure.png"
    if engine=="native":
        owned=work/"owned";owned.mkdir(mode=0o700)
        command=[str(a.binary.resolve()),"owned-flow",str(a.chrome.resolve()),str(owned),raw]
    else:
        e["WISPHELM_REFERENCE_CHROME"]=str(a.chrome.resolve())
        command=[str(a.reference_node.resolve()),str(a.reference_bridge.resolve()),raw,str(shot)]
    start=time.monotonic()
    proc=subprocess.run(command,capture_output=True,text=True,env=e,timeout=40)
    wall=round((time.monotonic()-start)*1000,1)
    (work/"stdout.json").write_text(proc.stdout);(work/"stderr.txt").write_text(proc.stderr)
    report=json.loads(proc.stdout)
    assert report["name"]==q["name"] and [x["id"] for x in report["steps"]]==[x["id"] for x in q["steps"]],report
    assert [x["index"] for x in report["steps"]]==list(range(1,25)),report
    statuses=[x["status"] for x in report["steps"]]
    want=["passed"]*24 if expected_failed is None else ["passed"]*(expected_failed-1)+["failed"]+["skipped"]*(24-expected_failed)
    assert (statuses,report["passed"],proc.returncode)==(want,expected_failed is None,0 if expected_failed is None else 1),(engine,tag,report,proc.returncode,work)
    process=None
    if engine=="native":
        children=list(owned.iterdir());assert len(children)==1
        process=cleanup(children[0])
        if report["screenshot"]:
            rel=pathlib.PurePosixPath(report["screenshot"]);assert rel.parts==(children[0].name,"failure.png")
            shot=owned/rel
    screenshot=None
    if expected_failed is not None and case!="redirect":
        assert report["screenshot"]
        screenshot=png(shot)
    else:assert not report["screenshot"] and not shot.exists()
    out={"engine":engine,"tag":tag,"case":case,"wallMs":wall,"report":report,"screenshot":screenshot,"process":process}
    (work/"verified.json").write_text(json.dumps(out,indent=2))
    print(engine,tag,"verified",f"failure step {expected_failed}" if expected_failed else "24/24",flush=True)
    return out
print("Evidence root:",root,flush=True)
results=[]
try:
    if a.baseline:
        results.append(run("native","baseline","pass",9))
        results.append(run("reference","baseline","pass"))
    else:
        for engine in ("native","reference"):
            for case,failed in (("pass",None),("wrong",15),("redirect",1),("timeout",18),("disabled",16)):
                results.append(run(engine,case,case,failed))
        for i in range(3):results.append(run("native",f"repeat-{i}","pass"))
        for engine in ("native","reference"):
            with concurrent.futures.ThreadPoolExecutor(max_workers=a.parallel) as pool:
                futures=[pool.submit(run,engine,f"parallel-{i}","pass") for i in range(a.parallel)]
                results.extend(f.result() for f in futures)
    assert not hits["forbidden"],hits
    summary={"baseline":a.baseline,"parallel":a.parallel,"results":results,"hits":dict(hits),"noTimingClaim":True}
    (root/"summary.json").write_text(json.dumps(summary,indent=2))
    print(json.dumps({"passed":True,"root":str(root),"runs":len(results),"hits":dict(hits),"noTimingClaim":True}),flush=True)
finally:
    server.shutdown();other.shutdown();server.server_close();other.server_close()
