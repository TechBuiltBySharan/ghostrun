#!/usr/bin/env python3
"""Build/verify/install a local experimental archive; no downloads or publication."""
import argparse
import gzip
import hashlib
import io
import json
import os
import platform
import re
import stat
import subprocess
import sys
import tarfile
from pathlib import Path

VERSION = "0.0.10"
BLOOD = "0.0.26"
BLOOD_COMMIT = "5e39bf1df33b6f948a10ad29dc8060682bf0233d"
ROOT = Path(__file__).resolve().parent
MAX_ARCHIVE = 64 * 1024 * 1024
MAX_MEMBER = 32 * 1024 * 1024
MACHINE = {"x86_64": 62, "aarch64": 183}
NOTICES = {
    "LICENSE": "b1fe69afe2f6fe0884efc8936dab69bbdf3a319b3828a965ee1304fbd6a60021",
    "THIRD-PARTY-NOTICES.md": "0920dac6e3c806e9d752e8ce3a78fa1b67db77ad0dd921880f85cd349963d9d5",
    "UNICODE-LICENSE.txt": "e7a93b009565cfce55919a381437ac4db883e9da2126fa28b91d12732bc53d96",
}
DOCS = ("README.md", "ROADMAP.md", "BROWSER-DRIVERS.md", "BENCHMARK.md",
        "BENCHMARK-v0.0.2.md", "QA-v0.0.3.md", "QA-v0.0.4.md")
SOURCE_FILES = DOCS + ("browser/bridge.mjs", "browser/package.json",
                       "browser/package-lock.json", "examples/health.json", "examples/smoke.flow.json")
PATHS = frozenset(("ghostrun-blood", "LICENSE", *SOURCE_FILES,
                   *("blood-notices/" + name for name in NOTICES)))


def reject(condition, detail):
    if not condition:
        raise ValueError(detail)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def machine():
    arch = platform.machine()
    reject(sys.platform == "linux" and arch in MACHINE, "only native Linux x86_64/aarch64 packaging is supported")
    return arch


def mode(name):
    return 0o755 if name == "ghostrun-blood" else 0o644


def binary_check(data, arch):
    reject(len(data) >= 64 and data[:6] == b"\x7fELF\x02\x01"
           and int.from_bytes(data[18:20], "little") == MACHINE[arch],
           "binary architecture does not match package host")


def read_regular(path, max_size=MAX_MEMBER):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as handle:
        st = os.fstat(handle.fileno())
        reject(stat.S_ISREG(st.st_mode) and 0 < st.st_size <= max_size, "not a bounded regular file")
        data = handle.read(max_size + 1)
        reject(0 < len(data) <= max_size and len(data) == st.st_size, "file size changed or too large")
        return data


def json_bytes(value):
    return (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode()


def manifest(files, arch):
    return {
        "format": 1, "name": "ghostrun-blood", "version": VERSION,
        "platform": "linux", "architecture": arch, "bloodCompiler": BLOOD,
        "bloodSourceCommit": BLOOD_COMMIT,
        "files": [{"path": name, "size": len(data), "sha256": sha(data), "mode": mode(name)}
                  for name, data in sorted(files.items())],
    }


def create(binary, blood_source, dest):
    arch = machine()
    files = {name: read_regular(ROOT / name) for name in SOURCE_FILES}
    files["LICENSE"] = read_regular(ROOT.parent.parent / "LICENSE")
    for name, expected in NOTICES.items():
        data = read_regular(blood_source / name)
        reject(sha(data) == expected, "Blood notice mismatch: " + name)
        files["blood-notices/" + name] = data
    binary_data = read_regular(binary)
    binary_check(binary_data, arch)
    binary_version = subprocess.run([str(binary.absolute()), "--version"], capture_output=True,
                                    text=True, timeout=10, check=True)
    reject(binary_version.stdout.strip() == VERSION, "built binary version mismatch")
    files["ghostrun-blood"] = binary_data
    entries = dict(files, **{"manifest.json": json_bytes(manifest(files, arch))})
    reject(sum(map(len, entries.values())) + 2048 * len(entries) + 10240 <= MAX_ARCHIVE, "expanded package too large")
    buffer = io.BytesIO()
    with gzip.GzipFile(fileobj=buffer, mode="wb", mtime=0, filename="") as compressed:
        with tarfile.open(fileobj=compressed, mode="w", format=tarfile.USTAR_FORMAT) as archive:
            for name, data in sorted(entries.items()):
                item = tarfile.TarInfo(name)
                item.size = len(data)
                item.mode = mode(name)
                item.mtime = item.uid = item.gid = 0
                archive.addfile(item, io.BytesIO(data))
    payload = buffer.getvalue()
    reject(len(payload) <= MAX_ARCHIVE, "archive too large")
    filename = f"ghostrun-blood-{VERSION}-linux-{arch}.tar.gz"
    dest.mkdir(mode=0o700)  # always a new directory; no replacing existing files
    archive_path = dest / filename
    with archive_path.open("xb") as out:
        out.write(payload)
    checksum = sha(payload)
    with (dest / (filename + ".sha256")).open("x", encoding="ascii") as out:
        out.write(checksum + "  " + filename + "\n")
    return archive_path, checksum


def verify(archive, expected):
    arch = machine()
    reject(re.fullmatch(r"[0-9a-f]{64}", expected) is not None, "expected SHA-256 must be 64 lowercase hex digits")
    payload = read_regular(archive, MAX_ARCHIVE)
    reject(sha(payload) == expected, "archive SHA-256 mismatch")
    entries = {}
    total = 0
    # Do not call extractall. Read a fixed file allowlist, reject all special files,
    # verify every payload before creating the installation directory.
    with gzip.GzipFile(fileobj=io.BytesIO(payload), mode="rb") as compressed:
        expanded = compressed.read(MAX_ARCHIVE + 1)
    reject(len(expanded) <= MAX_ARCHIVE, "expanded archive exceeds limit")
    with tarfile.open(fileobj=io.BytesIO(expanded), mode="r:") as stream:
        for item in stream:
            reject(item.name in PATHS | {"manifest.json"} and item.name not in entries,
                   "unexpected or duplicate archive path")
            reject(item.type == tarfile.REGTYPE and not item.pax_headers and item.mode == mode(item.name),
                   "non-canonical archive member")
            reject(0 < item.size <= MAX_MEMBER, "invalid archive member size")
            total += item.size
            reject(total <= MAX_ARCHIVE, "expanded archive exceeds limit")
            data = stream.extractfile(item).read(MAX_MEMBER + 1)
            reject(len(data) == item.size, "truncated archive member")
            entries[item.name] = data
    reject(set(entries) == PATHS | {"manifest.json"}, "missing archive members")
    actual_manifest = entries.pop("manifest.json")
    reject(actual_manifest == json_bytes(manifest(entries, arch)), "member checksum, mode or manifest mismatch")
    binary_check(entries["ghostrun-blood"], arch)
    for name, digest in NOTICES.items():
        reject(sha(entries["blood-notices/" + name]) == digest, "Blood notice mismatch")
    return entries, actual_manifest


def install(archive, expected, dest):
    entries, meta = verify(archive, expected)
    entries["manifest.json"] = meta
    dest.mkdir(mode=0o700)
    for name, data in sorted(entries.items()):
        target = dest / name
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd = os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, mode(name))
        with os.fdopen(fd, "wb") as out:
            out.write(data)
            os.fchmod(out.fileno(), mode(name))
    return dest / "ghostrun-blood"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    build = sub.add_parser("build")
    build.add_argument("binary", type=Path)
    build.add_argument("blood_source", type=Path, help="official pinned Blood source containing license notices")
    build.add_argument("new_output_directory", type=Path)
    check = sub.add_parser("verify")
    check.add_argument("archive", type=Path)
    check.add_argument("expected_sha256")
    copy = sub.add_parser("install")
    copy.add_argument("archive", type=Path)
    copy.add_argument("expected_sha256")
    copy.add_argument("new_install_directory", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "build":
            archive, digest = create(args.binary, args.blood_source, args.new_output_directory)
            print(json.dumps({"archive": str(archive), "sha256": digest}))
        elif args.command == "verify":
            _, meta = verify(args.archive, args.expected_sha256)
            print(meta.decode(), end="")
        else:
            print(install(args.archive, args.expected_sha256, args.new_install_directory))
    except (OSError, EOFError, ValueError, tarfile.TarError, subprocess.SubprocessError) as exc:
        print(f"Package refused: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
