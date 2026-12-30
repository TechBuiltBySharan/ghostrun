#!/usr/bin/env python3
"""Verify the actual chooser CLI, with optional real four-way demos."""
import argparse
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import mythkeel

P = pathlib.Path
SCRIPT = P(__file__).resolve().parent / "mythkeel.py"


class PreflightTests(unittest.TestCase):
    def test_exclusive_write(self):
        d = P(tempfile.mkdtemp(prefix="mythkeel-test-", dir="/tmp"))
        f = d / "saved.json"
        mythkeel.save(f, "original")
        with self.assertRaises(FileExistsError):
            mythkeel.save(f, "replacement")
        self.assertEqual(f.read_text(), "original")
        self.assertEqual(f.stat().st_mode & 0o777, 0o600)

    def test_private_unique_projects(self):
        a, b = mythkeel.Run(), mythkeel.Run()
        self.assertNotEqual(a.root, b.root)
        self.assertEqual(a.root.stat().st_mode & 0o777, 0o700)
        self.assertEqual(a.project.stat().st_mode & 0o777, 0o700)
        mythkeel.save(a.project / "existing", "keep")
        self.assertFalse((b.project / "existing").exists())
        self.assertEqual((a.project / "existing").read_text(), "keep")

    def test_invalid_path(self):
        d = P(tempfile.mkdtemp(prefix="mythkeel-test-", dir="/tmp"))
        f = d / "file"
        mythkeel.save(f, "data")
        link = d / "link"
        link.symlink_to(f)
        for bad in ("file", str(link)):
            with self.assertRaises(mythkeel.Problem):
                mythkeel.path(bad, "test")

    def test_interactive_defaults_and_explicit_selection(self):
        for answers, expected in [(("", ""), ("regular", "playwright")),
                                  (("2", "2"), ("blood", "wisphelm"))]:
            a = argparse.Namespace(runner=None, driver=None, chrome="/test/chrome",
                                   node="/test/node", regular_cli="/test/regular",
                                   blood_cli="/test/blood", wisphelm="/test/wisp", bridge="/test/bridge")
            with patch("sys.stdin.isatty", return_value=True), patch("builtins.input", side_effect=answers):
                mythkeel.choose(a)
            self.assertEqual((a.runner, a.driver), expected)
        with patch("sys.stdin.isatty", return_value=True), patch("builtins.input", return_value="3"):
            with self.assertRaises(mythkeel.Problem):
                mythkeel.choose(argparse.Namespace(runner=None, driver=None))

    def test_wrong_chrome_version(self):
        d = P(tempfile.mkdtemp(prefix="mythkeel-test-", dir="/tmp"))
        fake = d / "chrome-headless-shell"
        mythkeel.save(fake, "#!/bin/sh\nprintf '%s\\n' 'Google Chrome for Testing 0.0.0'\n")
        fake.chmod(0o700)
        r = subprocess.run([sys.executable, str(SCRIPT), "doctor", "--chrome", str(fake)],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 2, r.stdout + r.stderr)
        self.assertIn("Expected Chrome for Testing", r.stderr)
        self.assertFalse(r.stdout)

    def test_malformed_argument(self):
        r = subprocess.run([sys.executable, str(SCRIPT), "demo", "--runner", "invalid"],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 2)
        self.assertIn("invalid choice", r.stderr)


def live(a):
    flags = {
        ("regular", "playwright"): ["--node", a.node, "--regular-cli", a.regular_cli],
        ("regular", "wisphelm"): ["--node", a.node, "--regular-cli", a.regular_cli, "--wisphelm", a.wisphelm],
        ("blood", "playwright"): ["--blood-cli", a.blood_cli, "--node", a.node, "--bridge", a.bridge],
        ("blood", "wisphelm"): ["--blood-cli", a.blood_cli, "--wisphelm", a.wisphelm],
    }
    roots = []
    for (runner, driver), choice in flags.items():
        args = ["--runner", runner, "--driver", driver, "--chrome", a.chrome, *choice]
        for command in ("doctor", "demo"):
            r = subprocess.run([sys.executable, str(SCRIPT), command, *args],
                               capture_output=True, text=True, timeout=150)
            assert r.returncode == 0, (runner, driver, r.stdout, r.stderr)
            result = json.loads(r.stdout)
            if command == "demo":
                assert result["verdict"] == "PASS" and result["expected_demo_behavior"]
                assert [len(s) for s in result["step_statuses"]] == [3,24,3]
                roots.append(P(result["evidence"]))
                assert P(result["junit"]).is_file()
            print(runner, driver, command, "PASS", result["evidence"], flush=True)
    # Deliberate wrong-price failure travels through actual native end-to-end CLI.
    args = ["--runner", "blood", "--driver", "wisphelm", "--chrome", a.chrome,
            *flags[("blood", "wisphelm")]]
    r = subprocess.run([sys.executable, str(SCRIPT), "demo", "--case", "wrong", *args],
                       capture_output=True, text=True, timeout=150)
    assert r.returncode == 1, (r.stdout, r.stderr)
    result = json.loads(r.stdout)
    assert result["verdict"] == "FAIL" and result["expected_demo_behavior"]
    assert result["step_statuses"][1] == ["passed"]*14 + ["failed"] + ["skipped"]*9
    roots.append(P(result["evidence"]))
    assert len(set(roots)) == 5 and all((x/"summary.json").is_file() for x in roots)
    # Real valid Chrome + intentionally wrong Wisp binary preflight; no browser run.
    stubdir = P(tempfile.mkdtemp(prefix="mythkeel-test-", dir="/tmp"))
    fake = stubdir / "wisphelm"
    mythkeel.save(fake, "#!/bin/sh\nprintf '%s\\n' '0.0.3'\n")
    fake.chmod(0o700)
    r = subprocess.run([sys.executable, str(SCRIPT), "doctor", "--runner", "blood",
                        "--driver", "wisphelm", "--chrome", a.chrome, "--blood-cli", a.blood_cli,
                        "--wisphelm", str(fake)], capture_output=True, text=True, timeout=25)
    assert r.returncode == 2 and "Expected Wisphelm 0.0.4" in r.stderr, (r.stdout, r.stderr)
    print("Wrong price, unique evidence, wrong Wisphelm version PASS", flush=True)
    print(json.dumps({"passed": True, "demo_evidence": list(map(str, roots))}))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--live", action="store_true")
    for k in ("chrome", "node", "regular-cli", "blood-cli", "bridge", "wisphelm"):
        p.add_argument("--" + k)
    a = p.parse_args()
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(PreflightTests)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    if not result.wasSuccessful():
        sys.exit(1)
    if a.live:
        for k in ("chrome", "node", "regular_cli", "blood_cli", "bridge", "wisphelm"):
            if not getattr(a, k):
                p.error("--live needs --" + k.replace("_", "-"))
        live(a)
