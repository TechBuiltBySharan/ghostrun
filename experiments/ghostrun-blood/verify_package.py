#!/usr/bin/env python3
"""Archive integrity, no-overwrite installation and real fresh-consumer smoke."""
import argparse
import hashlib
import gzip
import http.server
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import threading
import xml.etree.ElementTree as ET

parser = argparse.ArgumentParser()
parser.add_argument("binary", type=Path)
parser.add_argument("blood_source", type=Path)
parser.add_argument("new_install_directory", type=Path)
args = parser.parse_args()
base = Path(tempfile.mkdtemp(prefix="ghostrun-package-"))
script = Path(__file__).resolve().with_name("package_cli.py")
install = args.new_install_directory.absolute()
version = "0.0.10"


def package_command(*arguments, code=0):
    result = subprocess.run([sys.executable, str(script), *map(str, arguments)],
                            capture_output=True, text=True, timeout=30)
    assert result.returncode == code, (arguments, result.returncode, result.stdout, result.stderr)
    return result.stdout


first = json.loads(package_command("build", args.binary.absolute(), args.blood_source.absolute(), base / "build1"))
second = json.loads(package_command("build", args.binary.absolute(), args.blood_source.absolute(), base / "build2"))
archive, checksum = Path(first["archive"]), first["sha256"]
assert archive.read_bytes() == Path(second["archive"]).read_bytes()
assert checksum == second["sha256"]
assert archive.with_suffix(archive.suffix + ".sha256").read_text() == f"{checksum}  {archive.name}\n"
assert package_command("build", args.binary.absolute(), args.blood_source.absolute(), base / "build1", code=1) == ""
assert hashlib.sha256(archive.read_bytes()).hexdigest() == checksum
meta = json.loads(package_command("verify", archive, checksum))
assert meta["version"] == version and meta["bloodCompiler"] == "0.0.26"
print(f"PASS byte-identical archives from one build, manifest and external checksum ({archive.stat().st_size} bytes)")


def bad_install(file, digest, label):
    target = base / ("refused-" + label)
    package_command("install", file, digest, target, code=1)
    assert not target.exists(), label


bad_install(archive, "0" * 64, "checksum")
tampered = base / "tampered.tar.gz"
tampered.write_bytes(archive.read_bytes() + b"tampered")
bad_install(tampered, checksum, "tampered")
# A compressed bomb with its own matching digest must still respect the
# expanded size bound before any archive entry is inspected or copied.
bomb = base / "oversized.tar.gz"
with gzip.open(bomb, "xb") as stream:
    for _ in range(65):
        stream.write(b"\x00" * (1024 * 1024))
bad_install(bomb, hashlib.sha256(bomb.read_bytes()).hexdigest(), "expanded-size")

# Compute fresh outer digests for malformed archives: ensure validation doesn't
# depend on the caller accidentally supplying a previous archive's checksum.
with tarfile.open(archive, "r:gz") as original:
    members = [(item, original.extractfile(item).read()) for item in original.getmembers()]


def malformed(label, changes):
    file = base / (label + ".tar.gz")
    with tarfile.open(file, "x:gz", format=tarfile.USTAR_FORMAT) as out:
        changes(out)
    bad_install(file, hashlib.sha256(file.read_bytes()).hexdigest(), label)


def normal(out):
    for info, content in members:
        out.addfile(info, io.BytesIO(content))


def traversal(out):
    normal(out)
    bad = tarfile.TarInfo("../escaped")
    bad.size = 1
    out.addfile(bad, io.BytesIO(b"x"))


def duplicate(out):
    normal(out)
    info, content = members[0]
    out.addfile(info, io.BytesIO(content))


def symlink(out):
    for info, content in members:
        if info.name == "ghostrun-blood":
            link = tarfile.TarInfo(info.name)
            link.type = tarfile.SYMTYPE
            link.linkname = "/etc/passwd"
            link.mode = 0o755
            out.addfile(link)
        else:
            out.addfile(info, io.BytesIO(content))


def missing(out):
    for info, content in members:
        if info.name != "README.md":
            out.addfile(info, io.BytesIO(content))


def changed_content(out):
    for info, content in members:
        if info.name == "README.md":
            content = b"X" + content[1:]
        out.addfile(info, io.BytesIO(content))


for name, mutation in (("traversal", traversal), ("duplicate", duplicate), ("symlink", symlink),
                       ("missing", missing), ("manifest-mismatch", changed_content)):
    malformed(name, mutation)
assert not (base / "escaped").exists()
print("PASS rejected corrupt checksum, expanded-size bomb, traversal, duplicate, symlink, missing and altered member; no destination created")

executable = Path(package_command("install", archive, checksum, install).strip())
assert executable == install / "ghostrun-blood"
assert json.loads((install / "manifest.json").read_text()) == meta
assert executable.stat().st_mode & 0o777 == 0o755
assert (install / "browser/package-lock.json").is_file()
occupied = base / "occupied"
occupied.mkdir()
(occupied / "keep").write_text("keep", encoding="utf8")
package_command("install", archive, checksum, occupied, code=1)
assert list(occupied.iterdir()) == [occupied / "keep"] and (occupied / "keep").read_text() == "keep"
print("PASS install refuses replacing existing paths; installed permissions and browser lock correct")

consumer = base / "separate-consumer-project"
consumer.mkdir()
hits = []


class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        hits.append(self.path)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"ok":true}')

    def log_message(self, *_):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fixture)
threading.Thread(target=server.serve_forever, daemon=True).start()


def run(*arguments, code=0):
    # A separate working directory; only the installed executable is on PATH,
    # and no compiler variables, LD_LIBRARY_PATH, Node or source tree are needed.
    result = subprocess.run(["ghostrun-blood", *arguments], cwd=consumer,
                            env={"PATH": str(install)}, capture_output=True, text=True, timeout=15)
    assert result.returncode == code, (arguments, result.returncode, result.stdout, result.stderr)
    return result.stdout


def fixture(expected):
    return {"version": "1.0.0", "flow": {"name": "Clean installed fixture", "graph": {"nodes": [
        {"id": "g", "type": "action", "action": "http:request", "method": "GET",
         "url": f"http://127.0.0.1:{server.server_port}/health"},
        {"id": "s", "type": "action", "action": "assert:response", "assert": "status", "expected": expected},
    ], "edges": []}}}


try:
    assert run("--version").strip() == version
    (consumer / "good.json").write_text(json.dumps(fixture(200)))
    (consumer / "wrong.json").write_text(json.dumps(fixture(201)))
    json.loads(run("init", "."))
    json.loads(run("suite:create", ".", "smoke", "good.json"))
    for invocation, code in ((("suite:run", ".", "smoke"), 0),
                             (("run", ".", "wrong.json"), 1), (("run", "."), 1)):
        report = json.loads(run(*invocation, code=code))
        assert report["report"]["success"] == (code == 0)
        run_id = report["runId"]
        assert json.loads(run("show", ".", run_id)) == report
        root = ET.parse(consumer / ".ghostrun-blood" / "runs" / run_id / "junit.xml").getroot()
        assert int(root.attrib["failures"]) == (code != 0)
    assert hits == ["/health", "/health"]
finally:
    server.shutdown()
    server.server_close()

print("PASS fresh PATH-only consumer: pass/fail/empty exit 0/1/1 with durable JSON/JUnit, actual two HTTP calls")
print("Package evidence:", base, "Installed binary:", executable)
