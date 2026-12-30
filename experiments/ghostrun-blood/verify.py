#!/usr/bin/env python3
"""Real CLI integration tests against an ephemeral local HTTP fixture, no secrets.
Optional --baseline points to an already installed ghostrun-cli alpha.18 JS entry.
No network except loopback. All reports are retained under a new temporary directory.
"""
import argparse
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

class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        requests.append(self.path)
        if self.path == "/slow":
            time.sleep(3)
        code = 404 if self.path == '/missing' else 302 if self.path == '/redirect' else 200
        self.send_response(code)
        if code == 302:
            self.send_header('Location', '/health')
        self.end_headers()
        try:
            self.wfile.write(b'{"ok":true}')
        except (BrokenPipeError, ConnectionResetError):
            pass
    def log_message(self, *_): pass

server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Fixture)
threading.Thread(target=server.serve_forever, daemon=True).start()
origin = f'http://127.0.0.1:{server.server_port}'

def flow(name, expected, url=None):
    return {'version': '1.0.0', 'exportedAt': '', 'flow': {'name': name, 'graph': {
        'nodes': [{'id': 'get', 'type': 'action', 'action': 'http:request', 'method': 'GET', 'url': url or origin + '/health'},
                  {'id': 'check', 'type': 'action', 'action': 'assert:response', 'assertType': 'status', 'expected': expected}],
        'edges': [{'source': 'get', 'target': 'check'}]}}}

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
        for path, name in [(good, 'Healthy'), (wrong, 'Wrong <&> "status"')]:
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
