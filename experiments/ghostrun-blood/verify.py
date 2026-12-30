#!/usr/bin/env python3
"""Real CLI integration tests against an ephemeral local HTTP fixture, no secrets.
Optional --baseline points to an already installed ghostrun-cli alpha.18 JS entry.
No network except loopback. All reports are retained under a new temporary directory.
"""
import argparse
import copy
import http.server
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys
import tempfile
import threading
import time
import xml.etree.ElementTree as ET

p = argparse.ArgumentParser()
p.add_argument('binary', type=Path)
p.add_argument('--baseline', type=Path)
p.add_argument('--node', default='node')
p.add_argument('--iterations', type=int, default=12)
args = p.parse_args()
binary = args.binary.resolve()
base = Path(tempfile.mkdtemp(prefix='ghostrun-blood-verify-'))
requests = []
mutations = []

class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        requests.append(self.path)
        if self.path == "/slow":
            time.sleep(3)
        code = 404 if self.path == '/missing' else 302 if self.path == '/redirect' else 200
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        if code == 302:
            self.send_header('Location', '/health')
        self.end_headers()
        try:
            bodies = {'/profile': b'{"user":{"id":42,"active":true,"nickname":null}}', '/ambiguous': b'{"user":{"id":42,"id":42}}', '/bad-json': b'not JSON', '/invalid-utf8': b'\xff', '/capture': json.dumps({'id':42,'active':True,'note':None,'name':'synthetic-marker"\\quoted\nvalue','bad':{'nested':1},'huge':'x'*5000,'wide':'x'*4000,'template':'{{do_not_expand}}'}).encode()}
            self.wfile.write(bodies.get(self.path, b'{"ok":true}'))
        except (BrokenPipeError, ConnectionResetError):
            pass
    def echo_json(self):
        requests.append(self.path)
        raw = self.rfile.read(int(self.headers.get('Content-Length','0')))
        data = json.loads(raw)
        mutations.append((self.command, self.path, data, self.headers.get('Content-Type'), self.headers.get('Accept')))
        self.send_response(201 if self.command == 'POST' else 200)
        self.send_header('Content-Type','application/json')
        self.end_headers()
        self.wfile.write(json.dumps({'data': data, 'method': self.command}).encode())
    do_POST = echo_json
    do_PUT = echo_json
    do_PATCH = echo_json
    def log_message(self, *_): pass

server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Fixture)
threading.Thread(target=server.serve_forever, daemon=True).start()
origin = f'http://127.0.0.1:{server.server_port}'

def flow(name, expected, url=None):
    return {'version': '1.0.0', 'exportedAt': '', 'flow': {'name': name, 'graph': {
        'nodes': [{'id': 'get', 'type': 'action', 'action': 'http:request', 'method': 'GET', 'url': url or origin + '/health'},
                  {'id': 'check', 'type': 'action', 'action': 'assert:response', 'assertType': 'status', 'expected': expected}],
        'edges': [{'source': 'get', 'target': 'check'}]}}}

def multi_flow(name, needle='"ok":true', expected=42):
    nodes = [
        {'id':'h', 'type':'action', 'action':'http:request', 'method':'GET', 'url':origin+'/health'},
        {'id':'hs', 'type':'action', 'action':'assert:response', 'assert':'status', 'expected':200},
        {'id':'hb', 'type':'action', 'action':'assert:response', 'assert':'body:contains', 'expected':needle},
        {'id':'p', 'type':'action', 'action':'http:request', 'method':'GET', 'url':origin+'/profile'},
        {'id':'ps', 'type':'action', 'action':'assert:response', 'assert':'status:range', 'min':200, 'max':299},
        {'id':'pi', 'type':'action', 'action':'assert:response', 'assert':'json:path', 'path':'$.user.id', 'expected':expected},
        {'id':'pa', 'type':'action', 'action':'assert:response', 'assert':'json:exists', 'path':'$.user.active'},
    ]
    edges = [{'source':a['id'],'target':b['id']} for a,b in zip(nodes,nodes[1:])]
    return {'version':'1.0.0','exportedAt':'','flow':{'name':name,'graph':{'nodes':nodes,'edges':edges}}}

def write(name, data):
    path = base / f'{name}.json'
    path.write_text(json.dumps(data), encoding='utf-8')
    return path

counter = 0

def invoke(paths, expected, counts, request_count=None):
    global counter
    counter += 1
    out = base / f'blood-{counter}.xml'
    before = len(requests)
    start = time.perf_counter()
    proc = subprocess.run([str(binary), str(out), *map(str, paths)], capture_output=True, text=True, timeout=15)
    elapsed = time.perf_counter() - start
    assert proc.returncode == expected, (proc.returncode, proc.stdout, proc.stderr)
    data = json.loads(proc.stdout)
    assert data['success'] is (expected == 0), data
    assert tuple(data[k] for k in ('total', 'passed', 'failed')) == counts, data
    assert Path(data['junitPath']) == out, data
    xml = ET.parse(out).getroot()
    assert (int(xml.attrib['tests']), int(xml.attrib['failures'])) == (max(1, counts[0]), counts[2] if counts[0] else 1)
    assert len(xml.findall('testcase')) == max(1, counts[0])
    assert len(xml.findall('.//failure')) == (counts[2] if counts[0] else 1)
    if request_count is not None:
        assert len(requests) - before == request_count, requests[before:]
    return elapsed, data, xml

try:
    version = subprocess.run([str(binary), '--version'], capture_output=True, text=True, timeout=15)
    assert version.returncode == 0 and version.stdout.strip() == '0.0.11', version.stdout
    good = write('good', flow('Healthy', 200))
    wrong = write('wrong', flow('Wrong <&> "status"', 201))
    no = write('missing', flow('Expected not found', 404, origin + '/missing'))
    redir = write('redirect', flow('Redirect status', 302, origin + '/redirect'))
    for label, paths, code, counts, calls in [
        ('pass', [good], 0, (1, 1, 0), 1), ('wrong', [wrong], 1, (1, 0, 1), 1),
        ('empty', [], 1, (0, 0, 0), 0), ('mixed', [good, wrong], 1, (2, 1, 1), 2),
        ('404', [no], 0, (1, 1, 0), 1), ('302 no follow', [redir], 0, (1, 1, 0), 1)]:
        _, data, xml = invoke(paths, code, counts, calls)
        if label == 'wrong':
            assert xml.find('testcase').attrib['name'] == 'Wrong <&> "status"'
            assert 'Expected status 201, got 200' in data['results'][0]['error']
        print(f'PASS {label} (exit {code})')
    legacy = flow('Legacy status', 200)
    legacy['flow']['graph']['nodes'][1]['assert'] = legacy['flow']['graph']['nodes'][1].pop('assertType')
    legacy['flow']['graph']['edges'] = []
    invoke([write('legacy', legacy)], 0, (1, 1, 0), 1)
    print('PASS legacy exported syntax')
    variants = []
    def variant(name, edit):
        f = flow(name, 200); edit(f['flow']['graph']); variants.append((name, f))
    variant('no-action', lambda g: g.update(nodes=[], edges=[]))
    variant('unsafe-url', lambda g: g['nodes'][0].update(url='https://example.invalid/'))
    variant('credentials', lambda g: g['nodes'][0].update(headers={'Authorization':'synthetic-only'}))
    variant('unsupported-assertion', lambda g: g['nodes'][1].update(assertType='body:contains'))
    variant('wrong-edge', lambda g: g['edges'][0].update(target='get'))
    variant('unexpected-action', lambda g: g['nodes'][0].update(action='click'))
    variant('missing-expected', lambda g: g['nodes'][1].pop('expected'))
    variant('conflicting-assert', lambda g: g['nodes'][1].update({'assert':'body:contains'}))
    variant('duplicated-id', lambda g: g['nodes'][1].update(id='get'))
    for label, f in variants:
        invoke([write(label, f)], 1, (1,0,1), 0)
        print(f'PASS rejected {label}, zero requests')
    malformed = base / 'malformed.json'; malformed.write_text('{bad')
    invoke([malformed], 1, (1,0,1), 0)
    duplicate = base / 'duplicate.json'; duplicate.write_text(json.dumps(flow('dup', 200)).replace('"method": "GET"', '"method": "POST", "method": "GET"'))
    invoke([duplicate], 1, (1,0,1), 0)
    invoke([base / 'does-not-exist.json'], 1, (1,0,1), 0)
    print('PASS malformed, duplicate key, and missing file rejected')
    existing = base / 'existing.xml'; existing.write_text('existing')
    before = len(requests)
    ret = subprocess.run([str(binary), str(existing), str(good)], capture_output=True, timeout=15)
    assert ret.returncode == 2 and existing.read_text() == 'existing' and len(requests) == before
    print('PASS report overwrite refused')
    _, slow_result, _ = invoke([write('slow', flow('Timeout', 200, origin + '/slow'))], 1, (1,0,1), 1)
    assert 'HTTP request failed' in slow_result['results'][0]['error']
    print('PASS HTTP timeout fails closed')
    bad_parent = base / 'not-a-directory'; bad_parent.write_text('unchanged')
    proc = subprocess.run([str(binary), str(bad_parent / 'out.xml'), str(good)], capture_output=True, timeout=15)
    assert proc.returncode == 2 and bad_parent.read_text() == 'unchanged'
    print('PASS report I/O error returns nonzero')

    # Multi-action evidence, strict parsing of entire graph before any HTTP, and fail-fast.
    multi = write('multi', multi_flow('Two requests, seven steps'))
    multi_bad = write('multi-bad', multi_flow('Stops before profile', needle='impossible'))
    before = len(requests)
    _, data, _ = invoke([multi],0,(1,1,0),2)
    assert requests[before:] == ['/health','/profile']
    steps = data['results'][0]['steps']
    assert [s['id'] for s in steps] == ['h','hs','hb','p','ps','pi','pa']
    assert [s['index'] for s in steps] == list(range(1,8))
    assert [s['status'] for s in steps] == ['passed']*7
    assert all(s['durationMs'] >= 0 for s in steps) and data['results'][0]['durationMs'] >= 0
    print('PASS multi-step ordered HTTP, status, body, JSON and evidence')
    before = len(requests)
    _, data, _ = invoke([multi_bad],1,(1,0,1),1)
    assert requests[before:] == ['/health']
    assert [s['status'] for s in data['results'][0]['steps']] == ['passed','passed','failed']+['skipped']*4
    print('PASS fail-fast marks later steps skipped and does not send request')
    _, data, _ = invoke([multi_bad,good],1,(2,1,1),2)
    assert [r['passed'] for r in data['results']] == [False,True]
    print('PASS failed flow does not prevent independent suite flow')
    def multi_case(label, edit, code, calls):
        f=multi_flow(label); edit(f['flow']['graph'])
        _, data, _=invoke([write(label,f)],code,(1,int(code==0),int(code!=0)),calls)
        print('PASS',label)
        return data
    multi_case('shuffled-edges',lambda g:g['edges'].reverse(),0,2)
    multi_case('legacy-no-edges',lambda g:g.update(edges=[]),0,2)
    multi_case('cycle', lambda g:g['edges'][-1].update(target='h'),1,0)
    multi_case('branch',lambda g:g['edges'][1].update(source='h'),1,0)
    multi_case('partial-edges',lambda g:g['edges'].pop(),1,0)
    multi_case('duplicate-edge',lambda g:g['edges'].__setitem__(1,copy.deepcopy(g['edges'][0])),1,0)
    multi_case('unsupported-last-node',lambda g:g['nodes'][-1].update(action='click'),1,0)
    multi_case('unexpected-unasserted-get',lambda g:g['nodes'].__setitem__(1,{'id':'hs','type':'action','action':'http:request','method':'GET','url':origin+'/profile'}),1,0)
    multi_case('assertion-first',lambda g:g['nodes'].reverse(),1,0)
    multi_case('unsafe-last-url',lambda g:g['nodes'][3].update(url='https://example.invalid/'),1,0)
    multi_case('bad-range',lambda g:g['nodes'][4].update(min=300,max=200),1,0)
    multi_case('empty-needle',lambda g:g['nodes'][2].update(expected=''),1,0)
    multi_case('templated-url',lambda g:g['nodes'][3].update(url=origin+'/{{variable}}'),1,0)
    multi_case('templated-expectation',lambda g:g['nodes'][2].update(expected='{{secret}}'),1,0)
    multi_case('unsupported-array-path',lambda g:g['nodes'][5].update(path='$.user[0]'),1,0)
    multi_case('missing-json-expected',lambda g:g['nodes'][5].pop('expected'),1,0)
    multi_case('typed-scalar-mismatch',lambda g:g['nodes'][5].update(expected='42'),1,2)
    multi_case('missing-json-path',lambda g:g['nodes'][5].update(path='$.user.missing'),1,2)
    multi_case('null-exists',lambda g:g['nodes'][6].update(path='$.user.nickname'),1,2)
    multi_case('ambiguous-json-key',lambda g:g['nodes'][3].update(url=origin+'/ambiguous'),1,2)
    multi_case('malformed-json-response',lambda g:g['nodes'][3].update(url=origin+'/bad-json'),1,2)
    multi_case('invalid-utf8-response',lambda g:g['nodes'][0].update(url=origin+'/invalid-utf8'),1,1)
    multi_case('null-equality',lambda g:g['nodes'][5].update(path='$.user.nickname',expected=None),0,2)

    # Real mutation calls target only this synthetic echo fixture; nothing is deleted or persisted.
    def mutation_flow(method, body=None, headers=None):
        f = flow(method, 201 if method == 'POST' else 200, origin + '/echo')
        g=f['flow']['graph']
        g['nodes'][0].update(method=method, body={'id':42,'active':True,'name':'Alice','note':None} if body is None else body,
                             headers={'Accept':'application/json','Content-Type':'application/json'} if headers is None else headers)
        g['nodes'].append({'id':'echo','type':'action','action':'assert:response','assertType':'json:path','path':'$.data.id','expected':42})
        g['edges'].append({'source':'check','target':'echo'})
        return f
    for method in ['POST','PUT','PATCH']:
        f=mutation_flow(method)
        _, data, _ = invoke([write(method,f)],0,(1,1,0),1)
        assert mutations[-1]==(method,'/echo',{'id':42,'active':True,'name':'Alice','note':None},'application/json','application/json'), mutations[-1]
        assert [x['status'] for x in data['results'][0]['steps']]==['passed']*3
        print('PASS actual typed JSON',method)
    for label, edit in [
      ('delete',lambda n:n.update(method='DELETE')),
      ('no-body',lambda n:n.pop('body')),
      ('null-body',lambda n:n.update(body=None)),
      ('body-list',lambda n:n.update(body=[42])),
      ('nested-body',lambda n:n.update(body={'id':{'nested':42}})),
      ('templated-body',lambda n:n.update(body={'id':'{{secret}}'})),
      ('huge-body',lambda n:n.update(body={'name':'x'*17000})),
      ('auth-header',lambda n:n.update(headers={'Authorization':'Bearer test'})),
      ('cookie-header',lambda n:n.update(headers={'Cookie':'test'})),
      ('header-injection',lambda n:n.update(headers={'Accept':'application/json\r\nX-Test: injected'})),
      ('header-type',lambda n:n.update(headers=None)),
      ('get-with-body',lambda n:n.update(method='GET')),
      ('arbitrary-content-type',lambda n:n.update(headers={'Content-Type':'text/plain'})),
    ]:
        f=mutation_flow('POST');edit(f['flow']['graph']['nodes'][0])
        invoke([write(label,f)],1,(1,0,1),0)
        print('PASS rejected',label,'zero requests')
    f=mutation_flow('POST')
    dup=base/'body-duplicate.json'
    dup.write_text(json.dumps(f).replace('"id": 42','"id": 99, "id": 42'))
    invoke([dup],1,(1,0,1),0)
    print('PASS duplicate JSON body key rejected')
    f=mutation_flow('POST')
    g=f['flow']['graph'];g['nodes'][1]['expected']=500
    g['nodes'].extend([{'id':'second','type':'action','action':'http:request','method':'PATCH','url':origin+'/echo','body':{'id':42}},
                       {'id':'second-check','type':'action','action':'assert:response','assertType':'status','expected':200}])
    g['edges'].extend([{'source':'echo','target':'second'},{'source':'second','target':'second-check'}])
    _, data, _=invoke([write('mutation-fail-fast',f)],1,(1,0,1),1)
    assert [x['status'] for x in data['results'][0]['steps']]==['passed','failed','skipped','skipped','skipped']
    print('PASS failed mutation assertion prevents later mutation')

    # Capture typed values only after a passing response assertion. Do not expand text.
    def variable_flow(name):
        nodes = [
            {'id':'source','type':'action','action':'http:request','method':'GET','url':origin+'/capture'},
            {'id':'source-ok','type':'action','action':'assert:response','assertType':'status','expected':200},
            *[{'id':'capture-'+k,'type':'action','action':'extract:response','variable':k,'path':'$.'+k} for k in ['id','active','note','name']],
            {'id':'echo','type':'action','action':'http:request','method':'POST','url':origin+'/echo','body':{'literal':'fixed'},'bodyVars':{'id':'id','active':'active','note':'note','name':'name'}},
            {'id':'echo-ok','type':'action','action':'assert:response','assertType':'status','expected':201},
            *[{'id':'echo-'+k,'type':'action','action':'assert:response','assertType':'json:path','path':'$.data.'+k,'expectedVar':k} for k in ['id','active','note','name']],
        ]
        return {'version':'1.0.0','flow':{'name':name,'graph':{'nodes':nodes,'edges':[]}}}
    f=variable_flow('capture-and-reuse')
    _, data, xml=invoke([write('capture-and-reuse',f)],0,(1,1,0),2)
    assert mutations[-1][2]=={'literal':'fixed','id':42,'active':True,'note':None,'name':'synthetic-marker"\\quoted\nvalue'}, mutations[-1]
    assert all(x['status']=='passed' for x in data['results'][0]['steps'])
    assert 'synthetic-marker' not in json.dumps(data) and 'synthetic-marker' not in ET.tostring(xml,encoding='unicode')
    print('PASS typed capture and safe JSON reuse, variable values absent from evidence')
    for label, change in [
        ('undeclared-variable', lambda n:n[6]['bodyVars'].update(id='unknown')),
        ('duplicate-capture', lambda n:n[3].update(variable='id')),
        ('invalid-variable-name', lambda n:n[2].update(variable='a.b')),
        ('capture-before-assertion', lambda n:n.__setitem__(slice(1,3),[n[2],n[1]])),
        ('variable-literal-conflict',lambda n:n[8].update(expected=42)),
        ('body-field-conflict',lambda n:n[6]['body'].update(id=42)),
        ('variable-non-string', lambda n:n[6]['bodyVars'].update(id=42)),
        ('variable-assertion-before-declaration',lambda n:(n[1].pop('expected'),n[1].update(assertType='json:path',path='$.id',expectedVar='id'))),
        ('cross-origin-variable-flow',lambda n:n[6].update(url='http://127.0.0.1:1/echo')),
        ('variable-in-url',lambda n:n[6].update(url=origin+'/{{id}}')),
        ('variable-in-get',lambda n:n[6].update(method='GET')),
        ('variable-body-nested',lambda n:n[6].update(bodyVars={'id':{'variable':'id'}})),
    ]:
        f=variable_flow(label)
        change(f['flow']['graph']['nodes'])
        invoke([write(label,f)],1,(1,0,1),0)
        print('PASS rejected',label,'before any HTTP')
    for path in ['$.missing','$.bad','$.huge','$.template']:
        f=variable_flow(path); f['flow']['graph']['nodes'][2].update(path=path)
        _,data,_=invoke([write('bad-capture-'+path[2:],f)],1,(1,0,1),1)
        assert data['results'][0]['steps'][2]['status']=='failed' and all(x['status']=='skipped' for x in data['results'][0]['steps'][3:])
        print('PASS capture failure skips subsequent request',path)
    f=variable_flow('ambiguous');f['flow']['graph']['nodes'][0]['url']=origin+'/ambiguous';f['flow']['graph']['nodes'][2]['path']='$.user.id'
    invoke([write('ambiguous-capture',f)],1,(1,0,1),1)
    f=variable_flow('large-reuse');n=f['flow']['graph']['nodes'];n[2]['path']='$.wide';n[6]['bodyVars']={f'copy{i}':'id' for i in range(5)}
    _,data,_=invoke([write('large-reuse',f)],1,(1,0,1),1)
    assert data['results'][0]['steps'][6]['status']=='failed'
    print('PASS expanded body size capped before transmission')
    f=variable_flow('bad-expectation');f['flow']['graph']['nodes'][8]['expectedVar']='name'
    _,data,_=invoke([write('variable-mismatch',f)],1,(1,0,1),2)
    assert data['results'][0]['steps'][8]['status']=='failed'
    print('PASS typed variable assertion mismatch')
    # Reuse a name in a separate flow independently. An undeclared reference never borrows prior case data.
    f=variable_flow('second-case');g=variable_flow('leak');g['flow']['graph']['nodes'][6]['bodyVars']['id']='other'
    invoke([write('first-case',f),write('leak',g)],1,(2,1,1),2)
    print('PASS variable scope isolated across suite cases')
    # Run the actual named-suite entry point repeatedly and read back stored evidence.
    project=base/'variable-project'; project.mkdir()
    (project/'capture.json').write_text(json.dumps(variable_flow('named-variable')))
    def project_call(*args, code=0):
        proc=subprocess.run([str(binary),*map(str,args)],capture_output=True,text=True,timeout=15)
        assert proc.returncode==code,(proc.stdout,proc.stderr)
        return json.loads(proc.stdout) if proc.stdout else None
    project_call('init',project)
    before=len(requests)
    project_call('suite:create',project,'capture','capture.json')
    assert len(requests)==before
    ids=[]
    for _ in range(2):
        manifest=project_call('suite:run',project,'capture')
        assert manifest['report']['success'] and 'synthetic-marker' not in json.dumps(manifest)
        ids.append(manifest['runId'])
        stored=project/'.ghostrun-blood'/'runs'/manifest['runId']
        assert project_call('show',project,manifest['runId'])==manifest
        assert 'synthetic-marker' not in (stored/'manifest.json').read_text()+(stored/'junit.xml').read_text()
    assert len(set(ids))==2 and len(requests)==before+4
    print('PASS named variable suite repeated with private append-only evidence')

    if args.baseline:
        cli = args.baseline.resolve()
        env = dict(os.environ, GHOSTRUN_QUIET='1', GHOSTRUN_AI_PROVIDER='ollama', GHOSTRUN_OLLAMA_URL='http://127.0.0.1:1', ANTHROPIC_API_KEY='')
        project = base / 'baseline'; home = base / 'baseline-home'; home.mkdir(); project.mkdir()
        env.update(HOME=str(home), USERPROFILE=str(home))
        (project / '.ghostrun' / 'data').mkdir(parents=True)
        (project / '.ghostrun' / 'config.json').write_text(json.dumps({'version':'1.0','policies':{'allowAiInCi':'off'}}))
        def node(*ar):
            return subprocess.run([args.node, str(cli), *ar], cwd=project, env=env, capture_output=True, text=True, timeout=30)
        version = node('--version'); assert version.returncode == 0 and version.stdout.strip() == '2.0.0-alpha.18', version.stdout
        for path, name in [(good, 'Healthy'), (wrong, 'Wrong <&> "status"'), (multi,'Two requests, seven steps'), (multi_bad,'Stops before profile')]:
            for ar in [('flow:import',str(path)), ('suite:create',path.stem), ('suite:add',path.stem,name)]:
                r=node(*ar); assert r.returncode == 0, (ar,r.stdout,r.stderr)
        assert node('suite:create','empty').returncode == 0
        def baseline(name, expected, counts):
            start=time.perf_counter(); r=node('suite:run',name,'--ci','--no-ai','--output','json','--reporter','junit'); elapsed=time.perf_counter()-start
            assert r.returncode == expected, (r.stdout,r.stderr)
            v=json.loads(r.stdout); assert v['success'] is (expected==0) and tuple(v[k] for k in ('total','passed','failed')) == counts, v
            root=ET.parse(project / v['junitPath']).getroot(); assert int(root.attrib['failures']) == (counts[2] if counts[0] else 1)
            return elapsed
        baseline('good',0,(1,1,0)); baseline('wrong',1,(1,0,1)); baseline('empty',1,(0,0,0))
        print('PASS published alpha.18 parity for pass/fail/empty')
        before=len(requests); baseline('multi',0,(1,1,0)); assert requests[before:]==['/health','/profile']
        before=len(requests); baseline('multi-bad',1,(1,0,1)); assert requests[before:]==['/health']
        print('PASS published alpha.18 seven-step and fail-fast parity')
        times_b=[]; times_n=[]
        for i in range(args.iterations):
            # Alternate order to reduce time-dependent bias; each run is a new process.
            if i%2:
                times_n.append(baseline('good',0,(1,1,0)))
                times_b.append(invoke([good],0,(1,1,0),1)[0])
            else:
                times_b.append(invoke([good],0,(1,1,0),1)[0])
                times_n.append(baseline('good',0,(1,1,0)))
        print(json.dumps({'iterations':args.iterations,'blood_ms_median':round(statistics.median(times_b)*1000,2),'alpha18_ms_median':round(statistics.median(times_n)*1000,2),'blood_ms':[round(t*1000,2) for t in times_b],'alpha18_ms':[round(t*1000,2) for t in times_n]},indent=2))
        times_b=[]; times_n=[]
        for i in range(args.iterations):
            if i%2:
                times_n.append(baseline('multi',0,(1,1,0)))
                times_b.append(invoke([multi],0,(1,1,0),2)[0])
            else:
                times_b.append(invoke([multi],0,(1,1,0),2)[0])
                times_n.append(baseline('multi',0,(1,1,0)))
        print(json.dumps({'workload':'seven-step two-request flow','iterations':args.iterations,'blood_ms_median':round(statistics.median(times_b)*1000,2),'alpha18_ms_median':round(statistics.median(times_n)*1000,2),'blood_ms':[round(t*1000,2) for t in times_b],'alpha18_ms':[round(t*1000,2) for t in times_n]},indent=2))
        if sys.platform == 'linux':
            # Measure a single child in a fresh wrapper process. Linux ru_maxrss is KiB.
            # Separate from timing so wrapper startup is not part of elapsed-time samples.
            wrapper = "import json,resource,subprocess,sys; p=subprocess.run(sys.argv[1:],capture_output=True,text=True,timeout=30); print(json.dumps({'rss':resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss,'code':p.returncode,'stdout':p.stdout}))"
            def peak(cmd, cwd=None, child_env=None):
                p = subprocess.run([sys.executable, '-c', wrapper, *map(str,cmd)], cwd=cwd, env=child_env, capture_output=True, text=True, timeout=40)
                assert p.returncode == 0, p.stderr
                data = json.loads(p.stdout); assert data['code'] == 0, data
                assert json.loads(data['stdout'])['success'] is True
                return data['rss']
            rss_b=[]; rss_n=[]
            for i in range(5):
                rss_b.append(peak([binary, base / f'rss-{i}.xml', good]))
                rss_n.append(peak([args.node, cli, 'suite:run', 'good', '--ci', '--no-ai', '--output', 'json', '--reporter', 'junit'], project, env))
            print(json.dumps({'rss_samples':5,'blood_peak_rss_kib_median':statistics.median(rss_b),'alpha18_peak_rss_kib_median':statistics.median(rss_n),'blood_peak_rss_kib':rss_b,'alpha18_peak_rss_kib':rss_n}, indent=2))
    print('Reports retained at',base)
finally:
    server.shutdown(); server.server_close()
