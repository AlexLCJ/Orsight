#!/usr/bin/env python3
"""Prepare the five real backtest examples shown in the default list.

Run once, explicitly:

    python -m scripts.prepare_backtest_examples

The command archives every non-example real job (and the legacy ``_demo`` folder)
under ``.cache/backtests-archive/<timestamp>/``, then creates the five examples
through the normal data adapter and deterministic engine. It is not called at
startup and never runs on page refresh. Running it again reuses the five example
jobs by their fixed clientRequestId and does not archive them as old tests.
"""

from __future__ import annotations

import datetime as dt
import json
import shutil
import sys
from pathlib import Path

from backend.backtest import jobs
from backend.paths import ROOT

ROOT_DIR = ROOT / ".cache" / "backtests"
ARCHIVE_ROOT = ROOT / ".cache" / "backtests-archive"
EXAMPLES = [
    ("600519", "贵州茅台"),
    ("000858", "五粮液"),
    ("601318", "中国平安"),
    ("600036", "招商银行"),
    ("300750", "宁德时代"),
]
START = "2022-07-01"
END = "2023-12-29"
CLIENT_PREFIX = "real-example-2026-11-03-"
PARAMS = {"start": START, "end": END, "fast": 5, "slow": 20, "capital": 1_000_000,
          "commissionBps": 3, "stampDutyBps": 5, "slippageBps": 2, "benchmark": "csi300"}


def client_id(code: str) -> str:
    return CLIENT_PREFIX + code


def read_request(directory: Path) -> dict:
    try:
        data = json.loads((directory / "request.json").read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def main() -> int:
    ROOT_DIR.mkdir(parents=True, exist_ok=True)
    keep_ids = {client_id(code) for code, _name in EXAMPLES}
    archive = ARCHIVE_ROOT / dt.datetime.now().strftime("%Y-%m-%dT%H-%M-%S")
    moved = []
    for directory in sorted(ROOT_DIR.iterdir()):
        if not directory.is_dir() or directory.name in {".lab", "index.json"}:
            continue
        if directory.name.startswith("bt_"):
            request = read_request(directory)
            if request.get("clientRequestId") in keep_ids:
                manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
                if manifest.get("state") == "succeeded":
                    continue
        archive.mkdir(parents=True, exist_ok=True)
        shutil.move(str(directory), str(archive / directory.name))
        moved.append(directory.name)
    if moved:
        index_path = ROOT_DIR / "index.json"
        try:
            index = json.loads(index_path.read_text(encoding="utf-8"))
            if isinstance(index, dict):
                index = {key: value for key, value in index.items()
                         if isinstance(value, dict) and (ROOT_DIR / str(value.get("jobId", ""))).is_dir()}
                index_path.write_text(json.dumps(index, ensure_ascii=False, indent=2), encoding="utf-8")
        except (OSError, ValueError):
            pass
        archive.mkdir(parents=True, exist_ok=True)
        (archive / "manifest.json").write_text(json.dumps({
            "archivedAt": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
            "reason": "默认回测列表只保留 5 个真实历史示例；旧测试任务可从此目录恢复。",
            "jobs": moved,
        }, ensure_ascii=False, indent=2), encoding="utf-8")

    store = jobs.Store(ROOT_DIR, runner=lambda _job_id: None)
    created = []
    failures = []
    for code, name in EXAMPLES:
        request = dict(PARAMS, clientRequestId=client_id(code), code=code)
        job = store.create(request)
        job_id = job["jobId"]
        if job.get("state") != "succeeded":
            store._run(job_id)
        job = store.get(job_id)
        if job.get("state") != "succeeded" or not (ROOT_DIR / job_id / "result.json").is_file():
            failures.append({"code": code, "name": name, "jobId": job_id,
                             "error": (job.get("error") or {}).get("message") or "任务未成功"})
            continue
        created.append({"code": code, "name": name, "jobId": job_id,
                        "state": job.get("state"), "summary": job.get("summary"),
                        "benchmark": (job.get("benchmark") or {}).get("id")})
    print("archived:", archive if moved else "none")
    print("archived jobs:", ", ".join(moved) if moved else "none")
    for row in created:
        metrics = row.get("summary") or {}
        print("%s %s %s total=%s mdd=%s trades=%s benchmark=%s" % (
            row["jobId"], row["code"], row["name"], metrics.get("totalReturn"),
            metrics.get("maxDrawdown"), metrics.get("tradeCount"), row.get("benchmark")))
    if failures:
        for row in failures:
            print("FAILED", row, file=sys.stderr)
        return 1
    print("exactly %d examples ready in %s" % (len(created), ROOT_DIR))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
