#!/usr/bin/env python3
"""Local, disposable fixture verification. Never attaches to a user profile."""
import argparse
import base64
import hashlib
import http.server
import json
import os
import pathlib
import signal
import socket
import socketserver
import struct
import subprocess
import tempfile
import threading
import time
import urllib.request

p = argparse.ArgumentParser()
p.add_argument("binary", type=pathlib.Path)
p.add_argument("--chrome", type=pathlib.Path)
a = p.parse_args()
binary = a.binary.resolve()
title = 'Phantom fixture <&> "quote"'

def child_env():
    # A test child gets no provider keys, proxy credentials, ambient browser settings,
    # user profile path or inherited Chrome configuration.
    return {"PATH":os.environ.get("PATH","/usr/bin:/bin"), "HOME":str(root),
            "TMPDIR":str(root),"XDG_CACHE_HOME":str(root/"cache"),
            "XDG_CONFIG_HOME":str(root/"config"),"LANG":"C.UTF-8"}

def invoke(ws, fixture, expected, rc, stage=None):
    t0 = time.monotonic()
    proc = subprocess.run([str(binary), ws, fixture, expected],
                          capture_output=True, text=True, timeout=9, env=child_env())
    elapsed = time.monotonic() - t0
    assert proc.returncode == rc, (proc.returncode, proc.stdout, proc.stderr)
    data = json.loads(proc.stdout)
    assert data["passed"] == (rc == 0), data
    if stage:
        assert data["stage"] == stage, data
    assert elapsed < 8, (elapsed, data)
    return {"code": rc, "evidence": data, "wallMs": round(elapsed * 1000, 1)}

class Fixture(http.server.BaseHTTPRequestHandler):
    hits = []
    def do_GET(self):
        Fixture.hits.append(self.path)
        if self.path != "/fixture":
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "default-src 'none'; base-uri 'none'; form-action 'none'")
        self.end_headers()
        self.wfile.write(b'<!doctype html><meta charset=utf-8><title>Phantom fixture &lt;&amp;&gt; &quot;quote&quot;</title><p>Inert local fixture</p>')
    def log_message(self,*_): pass

def exact(sock,n):
    out=bytearray()
    while len(out)<n:
        block=sock.recv(n-len(out))
        if not block: raise EOFError
        out.extend(block)
    return bytes(out)

def recv_frame(sock):
    h=exact(sock,2)
    assert h[0]&0x80, h
    op=h[0]&15
    assert h[1]&0x80, "client frames must be masked"
    n=h[1]&127
    if n==126: n=struct.unpack("!H",exact(sock,2))[0]
    if n==127: n=struct.unpack("!Q",exact(sock,8))[0]
    assert n<=65536
    mask=exact(sock,4)
    raw=exact(sock,n)
    return op,bytes(x^mask[i%4] for i,x in enumerate(raw))

def send_frame(sock,op,body):
    n=len(body)
    assert n<=65536
    if n<126: h=bytes([0x80|op,n])
    elif n<=65535: h=bytes([0x80|op,126])+struct.pack("!H",n)
    else: h=bytes([0x80|op,127])+struct.pack("!Q",n)
    sock.sendall(h+body)

def send_json(sock,obj):
    send_frame(sock,1,json.dumps(obj,separators=(",",":")).encode())

class Mock(socketserver.BaseRequestHandler):
    def handle(self):
        sock=self.request
        sock.settimeout(8)
        try:
            raw=bytearray()
            while not raw.endswith(b"\r\n\r\n"):
                raw.extend(exact(sock,1))
                assert len(raw)<=8192
            req=raw.decode("ascii").split("\r\n")
            assert req[0]=="GET /devtools/page/TEST HTTP/1.1",req[0]
            headers=dict((k.lower(),v.strip()) for k,v in [x.split(":",1) for x in req[1:] if x])
            accept=base64.b64encode(hashlib.sha1((headers["sec-websocket-key"]+"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest())
            sock.sendall(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "+accept+b"\r\n\r\n")
            for expected_id,expected_method in [(1,"Page.enable"),(2,"Page.navigate"),(3,"Runtime.evaluate")]:
                op, raw=recv_frame(sock)
                assert op==1
                got=json.loads(raw)
                assert (got["id"],got["method"])==(expected_id,expected_method),got
                self.server.commands.append(got)
                if expected_id==1 and self.server.mode=="timeout":
                    # Deliberately keep socket open but never reply; native deadline must expire.
                    self.server.stop.wait(7)
                    return
                if expected_id==1 and self.server.mode=="duplicate":
                    send_frame(sock,1,b'{"id":1,"id":1,"result":{}}')
                    return
                if expected_id==1 and self.server.mode=="wrong-id":
                    send_json(sock,{"id":99,"result":{}})
                    return
                if expected_id==1 and self.server.mode=="malformed":
                    send_frame(sock,1,b'not-json')
                    return
                if expected_id==1:
                    send_json(sock,{"method":"Page.lifecycleEvent","params":{}})
                    send_json(sock,{"id":1,"result":{}})
                elif expected_id==2:
                    assert got["params"]=={"url":self.server.fixture}
                    if self.server.mode=="navigate-error":
                        send_json(sock,{"id":2,"result":{"frameId":"mock-frame","errorText":"net::ERR_FAILED"}})
                        return
                    send_json(sock,{"id":2,"result":{"frameId":"mock-frame","loaderId":"mock-loader"}})
                else:
                    assert got["params"]=={"expression":"JSON.stringify({href:document.URL,title:document.title,ready:document.readyState})","returnByValue":True}
                    href=self.server.fixture if self.server.mode!="bad-url" else "https://example.invalid/"
                    state={"href":href,"title":title,"ready":"complete"}
                    send_json(sock,{"id":3,"result":{"result":{"type":"string","value":json.dumps(state)}}})
            try:
                op,payload=recv_frame(sock)
                if op==8: send_frame(sock,8,payload)
            except (OSError,EOFError): pass
        except (BrokenPipeError,ConnectionResetError,EOFError,TimeoutError): pass

def mock(mode, fixture, expected, rc, stage):
    srv=socketserver.ThreadingTCPServer(("127.0.0.1",0),Mock)
    srv.daemon_threads=True
    srv.mode=mode; srv.fixture=fixture; srv.commands=[]; srv.stop=threading.Event()
    thread=threading.Thread(target=srv.serve_forever,daemon=True);thread.start()
    try:
        result=invoke(f"ws://127.0.0.1:{srv.server_address[1]}/devtools/page/TEST",fixture,expected,rc,stage)
        if mode=="pass": assert [x["method"] for x in srv.commands]==["Page.enable","Page.navigate","Runtime.evaluate"]
        return result
    finally:
        srv.stop.set();srv.shutdown();srv.server_close();thread.join(timeout=1)

def real(chrome,fixture,root):
    # No no-sandbox flags, no pre-existing profile, no exposed remote debugging.
    user_data=root/"profile"
    user_data.mkdir(mode=0o700)
    stderr=root/"chrome-stderr.log"
    with stderr.open("wb") as out:
        proc=subprocess.Popen([str(chrome.resolve()),"--headless","--remote-debugging-address=127.0.0.1","--remote-debugging-port=0",
                              f"--user-data-dir={user_data}","--disable-background-networking","--disable-component-update",
                              "--disable-sync","--no-first-run","--no-default-browser-check","--no-proxy-server",
                              "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1","about:blank"],
                             stdin=subprocess.DEVNULL,stdout=out,stderr=out,start_new_session=True,env=child_env())
    try:
        ready=user_data/"DevToolsActivePort"
        stop=time.monotonic()+10
        while not ready.exists() and time.monotonic()<stop:
            if proc.poll() is not None:
                raise RuntimeError("Chrome exited before debugging ready: "+stderr.read_text()[-1500:])
            time.sleep(.05)
        if not ready.exists():
            raise RuntimeError("Chrome startup timeout: "+stderr.read_text()[-1500:])
        port=int(ready.read_text().splitlines()[0]);assert 0<port<=65535
        endpoint=f"http://127.0.0.1:{port}/json/list"
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(endpoint,timeout=2) as r:
            tabs=json.load(r)
        pages=[x for x in tabs if x.get("type")=="page" and x.get("url")=="about:blank"]
        assert len(pages)==1,tabs
        ws=pages[0]["webSocketDebuggerUrl"]
        assert ws.startswith(f"ws://127.0.0.1:{port}/devtools/page/")
        before=len(Fixture.hits)
        good=invoke(ws,fixture,title,0,"passed")
        assert Fixture.hits[before:].count("/fixture")>=1,Fixture.hits
        wrong=invoke(ws,fixture,"wrong title",1,"title_mismatch")
        return {"realChromiumPass":good,"realChromiumWrong":wrong,"fixtureHits":Fixture.hits}
    finally:
        # Terminate only the newly created, owned isolated Chrome process group.
        if proc.poll() is None:
            os.killpg(proc.pid,signal.SIGTERM)
            try: proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid,signal.SIGKILL);proc.wait(timeout=5)

server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture)
threading.Thread(target=server.serve_forever,daemon=True).start()
fixture=f"http://127.0.0.1:{server.server_port}/fixture"
root=pathlib.Path(tempfile.mkdtemp(prefix="phantom-proof-"))
try:
    checks={}
    for mode,expected,rc,stage in [("pass",title,0,"passed"),("pass","wrong",1,"title_mismatch"),
                                    ("wrong-id",title,1,"cdp_protocol_error"),
                                    ("duplicate",title,1,"cdp_protocol_error"),
                                    ("malformed",title,1,"cdp_protocol_error"),
                                    ("navigate-error",title,1,"navigation_failed"),
                                    ("bad-url",title,1,"navigation_failed"),
                                    ("timeout",title,1,"transport_failed_or_timeout")]:
        k=mode if expected==title else "wrong-title"
        checks[k]=mock(mode,fixture,expected,rc,stage)
    bads=[("wss://127.0.0.1:123/devtools/page/TEST",fixture),("ws://localhost:123/devtools/page/TEST",fixture),
          ("ws://127.0.0.1:123/devtools/browser/TEST",fixture),("ws://127.0.0.1:123/devtools/page/TEST","http://127.0.0.1:1/other")]
    for ws,url in bads: invoke(ws,url,title,2,"invalid_input")
    checks["invalidUrlCases"]=len(bads)
    checks["mockNoRealFixtureHits"]=not Fixture.hits
    assert not Fixture.hits
    print(json.dumps({"mockContract":checks},indent=2),flush=True)
    if a.chrome:
        print(json.dumps(real(a.chrome,fixture,root),indent=2),flush=True)
    else:
        print("No real Chromium supplied; only mock CDP contract verified.",flush=True)
    print("Harness artifact directory:",root,flush=True)
finally:
    server.shutdown();server.server_close()
