#!/usr/bin/env python3
"""Mythkeel local QA chooser (experimental, trusted synthetic fixture only)."""
import argparse
import http.server
import json
import os
import pathlib
import re
import subprocess
import struct
import sys
import tempfile
import threading
import xml.etree.ElementTree as ET

sys.dont_write_bytecode = True
from complex_fixture import HTML, plan

CHROME = "159.0.8154.112"
REGULAR = "2.0.0-alpha.18"
BLOOD = "0.0.11"
WISP = "0.0.4"
PLAYWRIGHT = "1.61.1"
Path = pathlib.Path


class Problem(RuntimeError):
    pass


def require(condition, message):
    if not condition:
        raise Problem(message)


def path(value, label, basename=None, executable=False):
    require(value, f"Supply --{label}; see the setup guide.")
    p = Path(value)
    require(p.is_absolute() and p.resolve(strict=True) == p and p.is_file(),
            f"--{label} must be an absolute canonical regular file (use realpath).")
    require(not basename or p.name == basename, f"--{label} must point to {basename}.")
    require(not executable or os.access(p, os.X_OK), f"--{label} is not executable.")
    return p


def read_json(p):
    require(p.is_file() and p.resolve(strict=True) == p, f"Invalid file: {p}")
    require(p.stat().st_size <= 8 * 1024 * 1024, f"Oversized JSON: {p}")
    return json.loads(p.read_text(encoding="utf-8"))


def save(p, content):
    # Create only; never replace a previously generated file.
    fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(content)


def write_json(p, obj):
    save(p, json.dumps(obj, indent=2) + "\n")


class Run:
    def __init__(self):
        self.root = Path(tempfile.mkdtemp(prefix="mythkeel-", dir="/tmp"))
        self.project = self.root / "project"
        self.home = self.root / "home"
        self.logs = self.root / "logs"
        for d in (self.project, self.home, self.logs):
            d.mkdir(mode=0o700)
        self.env = {"PATH": "/usr/bin:/bin", "HOME": str(self.home),
                    "TMPDIR": str(self.root), "LANG": "C.UTF-8",
                    "GHOSTRUN_QUIET": "1"}

    def command(self, label, args, allowed=(0,), timeout=100):
        r = subprocess.run([str(x) for x in args], cwd=self.project,
                           env=self.env, capture_output=True, text=True,
                           timeout=timeout, check=False)
        save(self.logs / (label + ".stdout"), r.stdout)
        save(self.logs / (label + ".stderr"), r.stderr)
        require(r.returncode in allowed,
                f"{label} returned {r.returncode}; see {self.logs}.")
        return r


def package(p, name, version):
    data = read_json(p)
    require(isinstance(data, dict) and data.get("name") == name and data.get("version") == version,
            f"Expected {name} {version} at {p}.")


def doctor(a, run):
    require(sys.platform.startswith("linux") and os.uname().machine == "x86_64",
            "Only Linux x86-64 is verified for the experimental chooser.")
    chrome = path(a.chrome, "chrome", "chrome-headless-shell", True)
    require(run.command("chrome-version", [chrome, "--version"], timeout=8).stdout.strip()
            == f"Google Chrome for Testing {CHROME}", f"Expected Chrome for Testing {CHROME}.")
    if a.runner == "regular" or a.driver == "playwright":
        node = path(a.node, "node", executable=True)
        v = run.command("node-version", [node, "--version"], timeout=8).stdout.strip()
        require(re.fullmatch(r"v22\.[0-9]+\.[0-9]+", v), "Expected Node.js 22.x.")
    else:
        node = None
        require(not a.node and not a.bridge, "Blood + Wisphelm does not need Node or bridge.")
    if a.runner == "regular":
        require(not a.blood_cli and not a.bridge, "Regular needs --regular-cli, not --blood-cli or --bridge.")
        cli = path(a.regular_cli, "regular-cli", "ghostrun.js")
        package(cli.parent / "package.json", "ghostrun-cli", REGULAR)
        package(cli.parent / "node_modules/playwright/package.json", "playwright", PLAYWRIGHT)
        # Older released alpha.18 shares a package version but lacks experimental flags.
        require(cli.stat().st_size <= 8 * 1024 * 1024 and
                "--comparison-wisphelm-v0.0.4" in cli.read_text(encoding="utf-8"),
                "Build the experimental comparison branch source; the published CLI is not this build.")
        prefix = [node, cli]
    else:
        require(not a.regular_cli, "Blood needs --blood-cli, not --regular-cli.")
        cli = path(a.blood_cli, "blood-cli", executable=True)
        require(run.command("blood-version", [cli, "--version"], timeout=8).stdout.strip()
                == BLOOD, f"Expected GhostRun Blood {BLOOD}.")
        prefix = [cli]
    if a.driver == "wisphelm":
        wisp = path(a.wisphelm, "wisphelm", executable=True)
        require(run.command("wisphelm-version", [wisp, "--version"], timeout=8).stdout.strip()
                == WISP, f"Expected Wisphelm {WISP}.")
        flags = (["--comparison-wisphelm-v0.0.4", wisp, chrome] if a.runner == "regular"
                 else ["--wisphelm-v0.0.4", wisp, chrome])
    else:
        require(not a.wisphelm, "Playwright does not need --wisphelm.")
        if a.runner == "blood":
            bridge = path(a.bridge, "bridge", "bridge.mjs")
            package(bridge.parent / "node_modules/playwright/package.json", "playwright", PLAYWRIGHT)
            require(bridge.stat().st_size <= 1024 * 1024 and
                    "chromiumSandbox" in bridge.read_text(encoding="utf-8"),
                    "Use the trusted pinned Blood comparison bridge.")
            flags = ["--playwright-pinned", node, bridge, chrome]
        else:
            flags = ["--comparison-playwright", chrome]
    return prefix, flags


def export(name, nodes):
    return {"version": "1.0.0", "flow": {"name": name, "graph": {"nodes": nodes, "edges": []}}}


def flow_docs(origin, case):
    def node(i, action, **kw):
        return dict(id=i, type="action", action=action, **kw)

    def api(name):
        return export(name, [
            node("get", "http:request", method="GET", url=origin + "/api-" + name),
            node("status", "assert:response", assertType="status", expected=200),
            node("json", "assert:response", assertType="json:path", path="$.ok", expected=True)])
    ui = export("registration", [
        node(s["id"], s["kind"], **{k: s[k] for k in ("url", "selector", "value") if s[k]})
        for s in plan(origin, "Mythkeel Demo", case)["steps"]])
    return {"first": api("first"), "registration": ui, "last": api("last")}


def safe_evidence(root, p):
    p = Path(p)
    require(p.is_absolute() and p.resolve(strict=True) == p and
            root in p.parents and p.is_file(), f"Evidence path escapes private project: {p}")
    return p


def validate_junit(root, p, outcomes):
    p = safe_evidence(root, p)
    require(p.stat().st_size <= 1024 * 1024, "Oversized JUnit report.")
    doc = ET.parse(p).getroot()
    cases = list(doc.iter("testcase"))
    require(len(cases) == 3 and
            [c.find("failure") is None and c.find("error") is None for c in cases] == outcomes,
            "JUnit outcomes differ from the CLI verdict.")
    return p


def valid_statuses(steps, passed, count):
    statuses = [s.get("status") for s in steps]
    require(len(statuses) == count, "Incomplete step evidence.")
    if passed:
        require(statuses == ["passed"] * count, "Passing case has non-passing steps.")
    else:
        require(statuses.count("failed") == 1, "Failed case must have one failed step.")
        i = statuses.index("failed")
        require(statuses == ["passed"] * i + ["failed"] + ["skipped"] * (count-i-1),
                "Fail/skip sequence is invalid.")
    return statuses


def execute(a, run, prefix, flags):
    hits = []

    class Fixture(http.server.BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            hits.append(self.path)
            if self.path == "/index":
                body, ct = HTML, "text/html; charset=utf-8"
            elif self.path in ("/api-first", "/api-last"):
                body, ct = b'{"ok":true}', "application/json"
            else:
                self.send_response(404)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", ct)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Security-Policy",
                             "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
            self.end_headers()
            self.wfile.write(body)

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fixture)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        origin = f"http://127.0.0.1:{server.server_port}"
        docs = flow_docs(origin, a.case)
        project = run.project
        for name, value in docs.items():
            write_json(project / (name + ".flow.json"), value)
        if a.runner == "regular":
            dot = project / ".ghostrun"
            dot.mkdir(mode=0o700)
            write_json(dot / "config.json", {"version": "1.0", "policies": {"allowAiInCi": "off"}})
            for name in docs:
                run.command("import-" + name, prefix + ["flow:import", project / (name + ".flow.json")])
            run.command("suite-create", prefix + ["suite:create", "demo"])
            for name in docs:
                run.command("suite-add-" + name, prefix + ["suite:add", "demo", name])
            cmd = prefix + ["suite:run", "demo", "--ci", "--no-ai", "--output",
                            "json", "--reporter", "junit"] + flags
        else:
            run.command("init", prefix + ["init", project])
            run.command("suite-create", prefix + ["suite:create-mixed", project, "demo",
                                                  "api:first.flow.json",
                                                  "browser:registration.flow.json", "api:last.flow.json"])
            cmd = prefix + ["suite:run", project, "demo"] + flags
        write_json(run.root / "command.json", [str(x) for x in cmd])
        r = run.command("demo", cmd, allowed=(0, 1))
        manifest = json.loads(r.stdout)
        report = manifest if a.runner == "regular" else manifest["report"]
        results = report["results"]
        require(len(results) == 3 and report["total"] == 3, "Expected three completed cases.")
        outcomes = [x["passed"] for x in results]
        require(all(type(x) is bool for x in outcomes) and report["success"] == all(outcomes)
                and (r.returncode == 0) == all(outcomes)
                and report["passed"] == sum(outcomes) and report["failed"] == 3 - sum(outcomes),
                "CLI exit code, counters and report disagree.")
        require([x['name'] for x in results] == list(docs), "CLI case order/name mismatch.")
        screenshots = []
        if a.runner == "regular":
            step_rows = []
            for x in results:
                require(re.fullmatch(r"[a-f0-9-]{36}", x["runId"] or ""), "Invalid run identifier.")
                folder = project / ".ghostrun" / "runs" / x["runId"]
                stored = read_json(safe_evidence(project, folder / "manifest.json"))
                require(stored.get("runId") == x["runId"] and stored.get("status") ==
                        ("passed" if x["passed"] else "failed") and stored.get("ghostrunVersion") == REGULAR
                        and stored.get("flowName") == x["name"], "Regular persisted manifest mismatch.")
                for shot in stored["artifacts"]["screenshots"]:
                    require(re.fullmatch(r"screenshots/step-[0-9]+-FAILED\.png", shot), "Unexpected screenshot path.")
                    screenshots.append(safe_evidence(project, folder / shot))
                rows = safe_evidence(project, folder / "steps.jsonl").read_text().splitlines()
                step_rows.append([json.loads(row) for row in rows])
            junit = Path(manifest["junitPath"])
            if not junit.is_absolute():
                junit = project / junit
        else:
            require(re.fullmatch(r"r[0-9]+-[a-f0-9]{32}", manifest["runId"]), "Invalid run identifier.")
            folder = project / ".ghostrun-blood" / "runs" / manifest["runId"]
            require(read_json(safe_evidence(project, folder / "manifest.json")) == manifest,
                    "Persisted Blood manifest differs from stdout.")
            safe_evidence(project, folder / "started")
            safe_evidence(project, folder / "complete")
            require(report["junitPath"] == "junit.xml", "Unexpected Blood JUnit path.")
            junit = folder / "junit.xml"
            step_rows = [x["steps"] for x in results]
            for i, result in enumerate(results, 1):
                if result.get("screenshot"):
                    require(result["screenshot"] == f"browser-{i}.png", "Unexpected Blood screenshot path.")
                    screenshots.append(safe_evidence(project, folder / result["screenshot"]))
        junit = validate_junit(project, junit, outcomes)
        for name, rows in zip(docs, step_rows):
            nodes = docs[name]["flow"]["graph"]["nodes"]
            index = "stepNumber" if a.runner == "regular" else "index"
            # Native API results use the assertion's typed kind, while regular
            # stores the encompassing assert:response action.
            actions = [node.get("assertType", node["action"]) if a.runner == "blood"
                       else node["action"] for node in nodes]
            require([row.get(index) for row in rows] == list(range(1, len(nodes)+1)) and
                    [row.get("action") for row in rows] == actions,
                    "Persisted step order/action mismatch.")
            if a.runner == "blood":
                require([row.get("id") for row in rows] == [node["id"] for node in nodes],
                        "Persisted Blood step IDs differ from the plan.")
        statuses = [valid_statuses(rows, passed, count)
                    for rows, passed, count in zip(step_rows, outcomes, (3, 24, 3))]
        wanted = ["passed"] * 24 if a.case == "pass" else ["passed"] * 14 + ["failed"] + ["skipped"] * 9
        contract = (statuses[0] == statuses[2] == ["passed"] * 3 and statuses[1] == wanted
                    and [x for x in hits if x != "/favicon.ico"] == ["/api-first", "/index", "/api-last"])
        for png in screenshots:
            require(png.stat().st_size <= 5*1024*1024, "Oversized screenshot.")
            header = png.read_bytes()[:24]
            require(len(header) == 24 and header[:8] == b"\x89PNG\r\n\x1a\n"
                    and header[12:16] == b"IHDR" and struct.unpack(">II", header[16:24]) == (800,600),
                    "Invalid screenshot PNG.")
        contract = contract and len(screenshots) == (1 if a.case == "wrong" else 0)
        summary = {"runner": a.runner, "driver": a.driver, "case": a.case,
                   "verdict": "PASS" if r.returncode == 0 else "FAIL",
                   "expected_demo_behavior": contract, "exit_code": r.returncode,
                   "step_statuses": statuses, "http_paths": hits,
                   "junit": str(junit), "screenshots": [str(x) for x in screenshots], "raw_json": str(run.logs / "demo.stdout"),
                   "project": str(project), "evidence": str(run.root)}
        write_json(run.root / "summary.json", summary)
        print(json.dumps(summary, indent=2))
        if not contract:
            print("Demo did not meet expected fixture behavior. See summary/evidence.", file=sys.stderr)
            return 1
        return r.returncode
    finally:
        server.shutdown()
        server.server_close()


def choose(a):
    require(sys.stdin.isatty(), "Interactive choose requires a terminal; use demo with explicit flags.")
    if a.runner is None:
        pick = input("Runner: [1] Regular GhostRun (default)  [2] Blood GhostRun: ").strip()
        require(pick in ("", "1", "2"), "Choose 1 or 2.")
        a.runner = "blood" if pick == "2" else "regular"
    if a.driver is None:
        pick = input("Browser: [1] Playwright (default)  [2] Wisphelm: ").strip()
        require(pick in ("", "1", "2"), "Choose 1 or 2.")
        a.driver = "wisphelm" if pick == "2" else "playwright"
    fields = ["chrome"]
    if a.runner == "regular" or a.driver == "playwright":
        fields.append("node")
    fields.append("regular_cli" if a.runner == "regular" else "blood_cli")
    if a.driver == "wisphelm":
        fields.append("wisphelm")
    elif a.runner == "blood":
        fields.append("bridge")
    for field in fields:
        if not getattr(a, field):
            setattr(a, field, input(f"Absolute {field.replace('_', ' ')} path: ").strip())


def main():
    p = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    p.add_argument("command", choices=("choose", "doctor", "demo"),
                   help="choose interactively; doctor verify tools; demo run synthetic API→UI→API")
    p.add_argument("--runner", choices=("regular", "blood"))
    p.add_argument("--driver", choices=("playwright", "wisphelm"))
    p.add_argument("--case", choices=("pass", "wrong"), default="pass",
                   help="wrong intentionally fails the price assertion and exits 1")
    for k in ("chrome", "node", "regular-cli", "blood-cli", "bridge", "wisphelm"):
        p.add_argument("--" + k, help="absolute canonical trusted file path")
    a = p.parse_args()
    run = None
    try:
        if a.command == "choose":
            choose(a)
        a.runner = a.runner or "regular"
        a.driver = a.driver or "playwright"
        run = Run()
        prefix, flags = doctor(a, run)
        if a.command == "doctor":
            print(json.dumps({"ready": True, "runner": a.runner, "driver": a.driver,
                              "version_checks_only": True, "evidence": str(run.root)}))
            return 0
        return execute(a, run, prefix, flags)
    except (RuntimeError, OSError, ValueError, TypeError, KeyError, IndexError, AttributeError, EOFError, ET.ParseError, subprocess.TimeoutExpired) as e:
        print(f"Mythkeel: {e}", file=sys.stderr)
        if run:
            print(f"Retained diagnostic evidence: {run.root}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
