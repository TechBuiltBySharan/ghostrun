#!/usr/bin/env python3
"""Exercise a live native MCP process, not an echo/mock MCP implementation."""
import http.server
import json
from pathlib import Path
import select
import subprocess
import sys
import tempfile
import threading
import xml.etree.ElementTree as ET

binary=Path(sys.argv[1]).resolve()
root=Path(tempfile.mkdtemp(prefix='ghostrun-mcp-'));project=root/'project';project.mkdir()
requests=[]
class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        requests.append(self.path);self.send_response(200);self.end_headers();self.wfile.write(b'{"ok":true}')
    def log_message(self,*_):pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Fixture);threading.Thread(target=server.serve_forever,daemon=True).start()
url=f'http://127.0.0.1:{server.server_port}/health'
def flow(name,expected):
    return {'version':'1.0.0','flow':{'name':name,'graph':{'nodes':[{'id':'get','type':'action','action':'http:request','method':'GET','url':url},{'id':'check','type':'action','action':'assert:response','assertType':'status','expected':expected}],'edges':[]}}}
def cli(*args,code=0):
    r=subprocess.run([str(binary),*map(str,args)],capture_output=True,text=True,timeout=10)
    assert r.returncode==code,(r.stdout,r.stderr)
    return json.loads(r.stdout) if r.stdout else None
def launch():
    return subprocess.Popen([str(binary),'mcp:serve',str(project)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,bufsize=0)
def rpc_line(obj):
    return (json.dumps(obj,separators=(',',':'))+'\n').encode()
def read(proc):
    assert select.select([proc.stdout],[],[],15)[0],'MCP response timeout'
    line=proc.stdout.readline()
    assert line.endswith(b'\n'),(line,proc.poll())
    return json.loads(line)
def send(proc,obj):
    proc.stdin.write(rpc_line(obj));proc.stdin.flush()
def request(proc,method,params=None,id=1):
    obj={'jsonrpc':'2.0','method':method,'id':id}
    if params is not None:obj['params']=params
    send(proc,obj);reply=read(proc);assert reply['id']==id and reply['jsonrpc']=='2.0',reply
    return reply
def tool(proc,name,args=None,id=5):
    params={'name':name}
    if args is not None:params['arguments']=args
    r=request(proc,'tools/call',params,id)['result']
    assert json.loads(r['content'][0]['text'])==r['structuredContent']
    return r
def init(proc):
    a=request(proc,'initialize',{'protocolVersion':'2025-11-25','capabilities':{},'clientInfo':{'name':'fixture','version':'1'}},'hello')
    assert a['result']['protocolVersion']=='2025-11-25' and a['result']['serverInfo']['version']=='0.0.10'
    send(proc,{'jsonrpc':'2.0','method':'notifications/initialized'})
def evidence(r,success,counts):
    x=r['structuredContent'];assert x['success'] is success
    assert tuple(x[k] for k in ('total','passed','failed'))==counts
    manifest=cli('show',project,x['runId']);assert manifest['report']['success'] is success
    assert (project/x['junitPath']).is_file()
    xml=ET.parse(project/x['junitPath']).getroot();assert int(xml.attrib['failures'])==(counts[2] if counts[0] else 1)
    return x['runId']
proc=None
try:
    for name,expected in [('good',200),('bad',201)]: (project/f'{name}.json').write_text(json.dumps(flow(name,expected)))
    cli('init',project);cli('suite:create',project,'good','good.json');cli('suite:create',project,'bad','bad.json')
    # Synthetic invalid/empty manifest; CLI itself rejects creating an empty suite.
    (project/'.ghostrun-blood'/'suites'/'empty.json').write_text(json.dumps({'schemaVersion':1,'name':'empty','flows':[]}))
    assert not requests
    proc=launch()
    assert request(proc,'tools/list')['error']['code']==-32000
    send(proc,{'jsonrpc':'2.0','method':'tools/call','params':{'name':'ghostrun_run_suite','arguments':{'name':'good'}}})
    assert not requests
    init(proc)
    assert request(proc,'ping')['result']=={}
    tools=request(proc,'tools/list')['result']['tools']
    assert {t['name'] for t in tools}=={'ghostrun_list_suites','ghostrun_run_suite','ghostrun_get_run'}
    assert {s['name'] for s in tool(proc,'ghostrun_list_suites')['structuredContent']['suites']}=={'good','bad','empty'}
    assert not requests
    print('PASS native stdio lifecycle, list discovery, notification cannot execute')
    ids=[]
    for name,success,counts in [('good',True,(1,1,0)),('bad',False,(1,0,1)),('empty',False,(0,0,0)),('good',True,(1,1,0))]:
        r=tool(proc,'ghostrun_run_suite',{'name':name},'run-'+name);assert r['isError'] is not success
        run_id=evidence(r,success,counts);ids.append(run_id)
        reread=tool(proc,'ghostrun_get_run',{'runId':run_id})
        assert not reread['isError'] and reread['structuredContent']==r['structuredContent']
    assert len(set(ids))==4 and requests==['/health']*3
    print('PASS actual MCP pass/fail/empty/repeat and immutable run readback')
    before=len(requests)
    for name,args in [('ghostrun_run_suite',{'name':'../escape'}),('ghostrun_run_suite',{'name':'good','project':'/tmp'}),('ghostrun_run_suite',{'name':'missing'}),('ghostrun_get_run',{'runId':'../escape'})]:
        r=tool(proc,name,args);assert r['isError'] and r['structuredContent']['success'] is False
    assert request(proc,'tools/call',{'name':'unknown','arguments':{}})['error']['code']==-32602
    proc.stdin.write(b'{bad\n');assert read(proc)['error']['code']==-32700
    proc.stdin.write(b'{"jsonrpc":"2.0","id":8,"method":"ping","method":"tools/call"}\n');assert read(proc)['error']['code']==-32600
    assert len(requests)==before
    # Multiple JSON-RPC messages in one write and one split frame.
    data=rpc_line({'jsonrpc':'2.0','id':'split','method':'ping'})
    proc.stdin.write(data[:9]);proc.stdin.write(data[9:]+rpc_line({'jsonrpc':'2.0','id':17,'method':'ping'}))
    assert read(proc)['id']=='split' and read(proc)['id']==17
    proc.stdin.close();assert proc.wait(timeout=10)==0
    print('PASS malformed and traversal input, batched writes, split frames and clean EOF')
    proc=launch();proc.stdin.write(b'x'*65537+b'\n');assert read(proc)['error']['code']==-32600
    proc.stdin.close();assert proc.wait(timeout=10)==2
    proc=launch();proc.stdin.write(b'{"not":"complete"');proc.stdin.close();assert proc.wait(timeout=10)==2
    print('PASS request frame limit and incomplete EOF fail closed')
    # Optional official SDK client proof against the exact binary and same fixture.
    if len(sys.argv)>2:
        sdk=Path(sys.argv[2]).resolve()
        r=subprocess.run(['node',str(sdk),str(binary),str(project)],capture_output=True,text=True,timeout=35)
        assert r.returncode==0,(r.stdout,r.stderr);print(r.stdout.strip())
finally:
    if proc is not None and proc.poll() is None:proc.terminate();proc.wait(timeout=10)
    server.shutdown();server.server_close()
