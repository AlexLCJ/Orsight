#!/usr/bin/env python3
"""Check every pinned package in requirements/*.lock.txt against the OSV vulnerability database.

    python tools/audit_locks.py            # exits 1 when any locked version has a known advisory
"""

from __future__ import annotations

import json
from pathlib import Path
import re
import sys
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
PIN = re.compile(r"^([A-Za-z0-9_.-]+)==(\S+)", re.M)


def locked():
    packages = {}
    for lock in sorted((ROOT / "requirements").glob("*.lock.txt")):
        for name, version in PIN.findall(lock.read_text(encoding="utf-8")):
            packages.setdefault((name.lower(), version.rstrip(" \\")), set()).add(lock.stem.split(".")[0])
    return packages


def post(url, payload):
    request = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"),
                                     headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=120) as response:
        return json.load(response)


def main():
    packages = locked()
    items = sorted(packages)
    result = post("https://api.osv.dev/v1/querybatch", {"queries": [
        {"package": {"name": name, "ecosystem": "PyPI"}, "version": version} for name, version in items]})
    findings = 0
    for (name, version), entry in zip(items, result["results"], strict=True):
        for vuln in entry.get("vulns") or []:
            findings += 1
            with urllib.request.urlopen("https://api.osv.dev/v1/vulns/" + vuln["id"], timeout=60) as response:
                detail = json.load(response)
            fixed = sorted({event["fixed"] for affected in detail.get("affected", [])
                            for rng in affected.get("ranges", []) for event in rng.get("events", []) if "fixed" in event})
            severity = detail.get("database_specific", {}).get("severity") or \
                [s.get("score") for s in detail.get("severity", [])]
            print(f"VULN {name}=={version} [{','.join(sorted(packages[(name, version)]))}] {vuln['id']} "
                  f"severity={severity} fixed={fixed} :: {(detail.get('summary') or '')[:120]}")
    print(f"checked {len(items)} pinned packages; {findings} known advisories")
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main())
