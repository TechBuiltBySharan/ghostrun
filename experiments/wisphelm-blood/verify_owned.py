#!/usr/bin/env python3
"""Exercise native-owned Chromium launch and cleanup on Linux, with inert loopback fixtures."""
import argparse
import http.server
import json
import os
import pathlib
import socket
import subprocess
import sys
import tempfile
import threading
import time

p = argparse.ArgumentParser()
p.add_argument("binary", type=pathlib.Path)
p.add_argument("--chrome", required=True, type=pathlib.Path)
a = p.parse_args()
binary = a.binary.resolve()
chrome = a.chrome.resolve()
title = 'Wisphelm owned fixture <&> "quote"'
root = pathlib.Path(tempfile.mkdtemp(prefix="wisphelm-owned-test-", dir="/tmp"))

class Fixture(http.server.BaseHTTPRequestHandler):
    hits = []
    def do_GET(self):
        Fixture.hits.append(self.path)
        if self.path != "/fixture":
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type","text/html; charset=utf-8")
        self.send_header("Cache-Control","no-store")
        self.send_header("Content-Security-Policy","default-src 'none'; base-uri 'none'; form-action 'none'")
        self.end_headers()
        self.wfile.write(b'<!doctype html><meta charset=utf-8><title>Wisphelm owned fixture &lt;&amp;&gt; &quot;quote&quot;</title><p>Inert local owned fixture</p>')
    def log_message(self,*_): pass

def driver_env():
    return {"PATH":"/usr/bin:/bin","HOME":str(root),"TMPDIR":str(root),"LANG":"C.UTF-8"}

def owned_invoke(executable, base, fixture, expected, rc, stage):
    t0=time.monotonic()
    result=subprocess.run([str(binary),"owned-run",str(executable),str(base),fixture,expected],
                          capture_output=True,text=True,timeout=24,env=driver_env())
    data=json.loads(result.stdout)
    assert result.returncode==rc,(result.returncode,result.stdout,result.stderr)
    assert data["passed"]==(rc==0) and data["stage"]==stage,data
    assert (time.monotonic()-t0)<23
    return {"code":rc,"evidence":data,"wallMs":round((time.monotonic()-t0)*1000,1)}

def process_state(pid):
    try:
        fields=(pathlib.Path("/proc")/str(pid)/"stat").read_text().rsplit(")",1)[1].split()
        return fields[0],int(fields[2])
    except (FileNotFoundError,ProcessLookupError,PermissionError): return None

def live_group(group):
    # Inspect only process-state/group metadata, never unrelated command lines/env.
    found=[]
    for path in pathlib.Path("/proc").iterdir():
        if not path.name.isdigit(): continue
        pid=int(path.name)
        state=process_state(pid)
        if state is not None and state[1]==group and state[0]!="Z": found.append(pid)
    return found

def assert_owned_stopped(run, launched):
    profile=run/"profile"
    assert run.stat().st_mode&0o777==0o700 and profile.stat().st_mode&0o777==0o700
    marker=run/"owner.pid"
    if launched:
        assert marker.stat().st_mode&0o777==0o600
        pid=int(marker.read_text());assert pid>1
        until=time.monotonic()+4
        while time.monotonic()<until and live_group(pid): time.sleep(.05)
        assert not live_group(pid),("owned process group remains live",live_group(pid))
        state=process_state(pid)
        assert state is None or state[1]!=pid,("owned leader not reaped",state)
    else:
        assert not marker.exists()
    ready=profile/"DevToolsActivePort"
    if ready.exists() and not ready.is_symlink():
        try: port=int(ready.read_text().splitlines()[0])
        except (ValueError,IndexError): port=0
        if 0<port<=65535:
            with socket.socket() as sock:
                sock.settimeout(.3)
                assert sock.connect_ex(("127.0.0.1",port))!=0,"owned debug port remains reachable"

def one_new_run(base, old):
    new=set(base.iterdir())-old;assert len(new)==1,new
    return new.pop()

def process_double(mode, fixture):
    folder=root/("fake-"+mode);folder.mkdir(mode=0o700)
    program=folder/"chrome-headless-shell"
    program.write_text("#!"+sys.executable+"\n"+
        "mode="+repr(mode)+"\n"+"fixture="+repr(fixture)+"\n"+r'''
import pathlib,sys,time,subprocess,os,http.server,json
if '--version' in sys.argv:
    print('wrong version' if mode=='wrong_version' else 'Google Chrome for Testing 159.0.8154.112')
    sys.exit(0)
p=pathlib.Path(next(x.split('=',1)[1] for x in sys.argv if x.startswith('--user-data-dir=')))
(p/'fixture-child-pid').write_text(str(os.getpid()))
if mode=='exit_early': sys.exit(3)
child=subprocess.Popen([sys.executable,'-c','import time; time.sleep(30)'])
(p/'fixture-grandchild-pid').write_text(str(child.pid))
if mode=='bad_port':
    (p/'DevToolsActivePort').write_text('0\n/devtools/browser/e64cb75b-c9cb-49a2-a06f-743f9c593299\n')
if mode=='symlink_port':
    (p/'fake-target').write_text('1\n/devtools/browser/e64cb75b-c9cb-49a2-a06f-743f9c593299\n')
    (p/'DevToolsActivePort').symlink_to(p/'fake-target')
if mode in ('redirect','wrong_identity','multiple_pages','wrong_page_ws'):
    uuid='e64cb75b-c9cb-49a2-a06f-743f9c593299'
    class Debug(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            with (p/'discovery-requests.txt').open('a') as log:
                log.write(self.path+'\n')
            if self.path=='/json/version':
                if mode=='redirect':
                    self.send_response(302); self.send_header('Location',fixture);self.end_headers();return
                browser_url=f'ws://127.0.0.1:{server.server_port}/devtools/browser/{uuid}'
                if mode=='wrong_identity':browser_url='ws://127.0.0.1:1/devtools/browser/'+uuid
                body={'Browser':'HeadlessChrome/159.0.8154.112','webSocketDebuggerUrl':browser_url}
            elif self.path=='/json/list':
                ws=f'ws://127.0.0.1:{server.server_port}/devtools/page/PAGE'
                if mode=='wrong_page_ws':ws='ws://127.0.0.1:1/devtools/page/PAGE'
                page={'id':'PAGE','type':'page','url':'about:blank','webSocketDebuggerUrl':ws}
                body=[page,page] if mode=='multiple_pages' else [page]
            else:
                self.send_error(404);return
            data=json.dumps(body).encode()
            self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
        def log_message(self,*_):pass
    server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Debug)
    (p/'DevToolsActivePort').write_text(str(server.server_port)+'\n/devtools/browser/'+uuid+'\n')
    server.serve_forever()
time.sleep(30)
''')
    program.chmod(0o700)
    return program

def assert_double_children_stopped(profile):
    # PIDs are from the synthetic process double's own private profile.
    for leaf in ("fixture-child-pid","fixture-grandchild-pid"):
        f=profile/leaf
        if not f.exists(): continue
        pid=int(f.read_text())
        until=time.monotonic()+4
        while time.monotonic()<until:
            state=process_state(pid)
            if state is None or state[0]=="Z": break
            time.sleep(.05)
        else: raise AssertionError(("test-owned child remains running",pid))

server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture)
threading.Thread(target=server.serve_forever,daemon=True).start()
fixture=f"http://127.0.0.1:{server.server_port}/fixture"
try:
    assert subprocess.check_output([str(binary),"--version"],text=True,env=driver_env()).strip()=="0.0.3"
    base=root/"owned";base.mkdir(mode=0o700)
    public=root/"not-private";public.mkdir(mode=0o755)
    sym=root/"root-link";sym.symlink_to(base,target_is_directory=True)
    invalid={}
    for name,tmp,url,exe in [
        ("nonprivate-root",public,fixture,chrome),
        ("symlink-root",sym,fixture,chrome),
        ("nonfixture-path",base,fixture+"/no",chrome),
        ("missing-binary",base,fixture,root/"missing"/"chrome-headless-shell")]:
        invalid[name]=owned_invoke(exe,tmp,url,title,2,"invalid_input")
    assert not list(base.iterdir()) and not list(public.iterdir()) and not Fixture.hits
    print("Native owned preflight:",json.dumps(invalid),flush=True)

    doubles=[]
    for mode in ("wrong_version","exit_early","bad_port","symlink_port","timeout","redirect","wrong_identity","multiple_pages","wrong_page_ws"):
        prog=process_double(mode,fixture)
        stage={"wrong_version":"browser_version_invalid","exit_early":"browser_launch_failed"}.get(mode,"owned_discovery_failed")
        old=set(base.iterdir())
        result=owned_invoke(prog,base,fixture,title,1,stage)
        run=one_new_run(base,old)
        assert_owned_stopped(run,mode!="wrong_version")
        assert_double_children_stopped(run/"profile")
        if mode in ("bad_port","symlink_port","timeout","redirect","wrong_identity","multiple_pages","wrong_page_ws"):
            assert (run/"profile"/"fixture-grandchild-pid").is_file()
        if mode in ("redirect","wrong_identity","multiple_pages","wrong_page_ws"):
            log=(run/"profile"/"discovery-requests.txt").read_text().splitlines()
            assert log==(["/json/version"] if mode in ("redirect","wrong_identity") else ["/json/version","/json/list"]),log
        doubles.append({"mode":mode,"result":result})
    assert not Fixture.hits
    print("Native owned startup/failure/cleanup doubles:",json.dumps(doubles),flush=True)

    old=set(base.iterdir())
    good=owned_invoke(chrome,base,fixture,title,0,"passed")
    run1=one_new_run(base,old)
    assert_owned_stopped(run1,True)
    old=set(base.iterdir())
    wrong=owned_invoke(chrome,base,fixture,"wrong title",1,"title_mismatch")
    run2=one_new_run(base,old)
    assert_owned_stopped(run2,True)
    assert run1!=run2 and Fixture.hits==["/fixture","/fixture"],Fixture.hits
    print(json.dumps({"nativeOwnedChromiumPass":good,"nativeOwnedChromiumWrong":wrong,
                      "freshProfiles":2,"actualFixtureHits":Fixture.hits,
                      "ownedDebugPortsClosed":True,"noLiveOwnedGroupMembers":True},indent=2),flush=True)
    print("Evidence directory:",root,flush=True)
finally:
    server.shutdown();server.server_close()
