"""Backtest job store: immutable snapshots, deterministic runs, Notebook artifacts.

The Python service owns every state transition. JupyterLab is only a viewer/editor for
the same ``strategy.ipynb``; kernel output is not written back into the product result.
See docs/adr/0002-backtest-notebook-artifact-contract.md.
"""

from __future__ import annotations

import csv
import datetime as dt
import hashlib
import json
import re
import secrets
import threading
import traceback
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen

from backend.backtest import engine as backtest_engine
from backend.data import benchmarks
from backend.paths import ROOT

SCHEMA_VERSION = 1
JOB_ID = re.compile(r"^bt_[0-9a-f]{12}$")
CLIENT_ID = re.compile(r"^[A-Za-z0-9._:-]{8,64}$")
TERMINAL = {"succeeded", "failed", "cancelled"}
# Optional provenance recorded next to the closed backtest parameter schema. This is
# metadata only: it never changes the deterministic calculation or the result digest.
SOURCE_KEYS = {"kind", "draftId", "draftVersion", "confirmationId", "sessionId",
               "strategyId", "strategyVersion", "strategyName"}
KLINE_URL = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?"
SOURCE = "腾讯财经（前复权日线）"
SOURCE_URL = "https://gu.qq.com/"
# The Tencent endpoint returns at most 640 daily bars per request regardless of the
# count parameter, so long ranges must be paged backwards and merged.
TENCENT_WINDOW_CAP = 640
MAX_FETCH_WINDOWS = 12


class JobError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


class DataError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code, self.message = code, message


def _now():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def _sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def tencent_symbol(code):
    if code.startswith(("60", "68")):
        return "sh" + code
    if code.startswith(("43", "83", "87", "92")):
        return "bj" + code
    return "sz" + code


def _fetch_window(code, start, end, timeout=20, symbol=None, qfq=True):
    """One Tencent window: daily bars ending at ``end``.

    Stocks use the forward-adjusted ``fqkline`` endpoint; benchmark indexes pass their
    explicit provider symbol (for example ``sh000300``) and ``qfq=False``. Same field
    order as ta_cn_data.py (date, open, close, high, low, volume). No synthetic
    fallback: failures become DATA_UNAVAILABLE.
    """
    symbol = symbol or tencent_symbol(code)
    param = "%s,day,%s,%s,2000,%s" % (symbol, start, end, "qfq" if qfq else "")
    request = Request(KLINE_URL + "param=" + quote(param, safe=","),
                      headers={"User-Agent": "Mozilla/5.0 TradingAssistant"})
    try:
        with urlopen(request, timeout=timeout) as response:
            payload = json.loads(response.read(8 * 1024 * 1024).decode("utf-8"))
    except (OSError, ValueError) as exc:
        raise DataError("DATA_UNAVAILABLE", "行情接口不可用（%s）" % type(exc).__name__) from exc
    node = ((payload.get("data") or {}).get(symbol) or {}) if isinstance(payload, dict) else {}
    rows = node.get("qfqday") or node.get("day") or []
    bars = []
    for row in rows:
        if not isinstance(row, list) or len(row) < 6:
            continue
        try:
            bars.append({"date": str(row[0]), "open": float(row[1]), "close": float(row[2]),
                         "high": float(row[3]), "low": float(row[4]), "volume": float(row[5])})
        except (TypeError, ValueError):
            continue
    bars = [bar for bar in bars if re.fullmatch(r"\d{4}-\d{2}-\d{2}", bar["date"])]
    bars.sort(key=lambda bar: bar["date"])
    return bars


def fetch_daily(code, start, end, timeout=20):
    """Forward-adjusted daily bars covering ``start``..``end``.

    The source returns at most 640 rows per request (the newest ones ending at the
    requested end date), so this pages backwards window by window and merges. If the
    merged history still does not reach ``start``, the job fails with DATA_INSUFFICIENT
    instead of silently running on a truncated range.
    """
    warmup = (dt.date.fromisoformat(start) - dt.timedelta(days=400)).isoformat()
    collected = {}
    window_end = end
    earliest = None
    for _ in range(MAX_FETCH_WINDOWS):
        rows = _fetch_window(code, warmup, window_end, timeout=timeout)
        if not rows:
            break
        window_first = rows[0]["date"]
        added = False
        for row in rows:
            if row["date"] not in collected:
                collected[row["date"]] = row
                added = True
        if earliest is None or window_first < earliest:
            earliest = window_first
        # A short window means the source has no older data; reaching the warm-up
        # start means the whole requested history is covered.
        if not added or len(rows) < TENCENT_WINDOW_CAP or window_first <= warmup:
            break
        window_end = (dt.date.fromisoformat(window_first) - dt.timedelta(days=1)).isoformat()
    bars = [collected[date] for date in sorted(collected)]
    if not bars:
        raise DataError("DATA_UNAVAILABLE", "该代码没有可用的前复权日线")
    if bars[0]["date"] > start:
        raise DataError("DATA_INSUFFICIENT",
                        "该区间数据不完整：来源最早只能回溯到 %s（腾讯前复权日线），"
                        "请把开始日期改为不早于该日期或缩短区间，不能静默用截断数据回测" % bars[0]["date"])
    if not any(start <= bar["date"] <= end for bar in bars):
        raise DataError("DATA_INSUFFICIENT", "所选区间内没有交易日数据")
    return bars


def snapshot_document(code, bars):
    return {"schemaVersion": SCHEMA_VERSION, "contractVersion": backtest_engine.CONTRACT_VERSION,
            "code": code, "adjustment": "qfq", "source": SOURCE, "sourceUrl": SOURCE_URL, "bars": bars,
            "fields": [field["name"] for field in backtest_engine.DATA_FIELDS],
            "hash": backtest_engine.digest({"code": code, "adjustment": "qfq", "bars": bars})}


def _write_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".tmp")
    temp.write_text(json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True), encoding="utf-8")
    temp.replace(path)


def _read_json(path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def experiment_versions(manifest):
    """Original run plus any imported user-edited Notebook results."""
    experiments = manifest.get("experiments")
    if isinstance(experiments, list) and experiments:
        return experiments
    if manifest.get("state") != "succeeded":
        return []
    return [{"version": "v1", "label": "原始版本", "customCode": False,
             "resultHash": manifest.get("resultHash"),
             "createdAt": manifest.get("finishedAt") or manifest.get("createdAt")}]


def public_job(manifest, request, result=None):
    job = {
        "jobId": manifest["jobId"], "state": manifest["state"], "demo": False,
        "createdAt": manifest.get("createdAt"), "updatedAt": manifest.get("updatedAt"),
        "startedAt": manifest.get("startedAt"), "finishedAt": manifest.get("finishedAt"),
        "code": request.get("code"), "range": {"start": request.get("start"), "end": request.get("end")},
        "params": request.get("params") or {},
        "source": request.get("source") or None,
        "versions": manifest.get("versions") or {},
        "notebook": manifest.get("notebook") or None,
        "experiments": experiment_versions(manifest),
        "data": manifest.get("data") or None,
        "benchmark": manifest.get("benchmark") or None,
        "resultHash": manifest.get("resultHash"),
        "error": manifest.get("error") or None,
        "cancelRequestedAt": manifest.get("cancelRequestedAt"),
    }
    if result and manifest.get("state") == "succeeded":
        job["summary"] = result.get("metrics")
    return job


def clean_source(raw):
    """Validate the optional provenance recorded for a job created from a draft."""
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise JobError(400, "INVALID_INPUT", "任务来源格式不正确")
    unknown = sorted(set(raw) - SOURCE_KEYS)
    if unknown:
        raise JobError(400, "INVALID_INPUT", "任务来源包含不支持的字段：%s" % "、".join(unknown))
    source = {}
    for key, value in raw.items():
        if value is None or value == "":
            continue
        if key == "draftVersion":
            if isinstance(value, bool) or not isinstance(value, int) or value < 1:
                raise JobError(400, "INVALID_INPUT", "草案版本不正确")
            source[key] = value
        else:
            if not isinstance(value, str) or len(value) > 120:
                raise JobError(400, "INVALID_INPUT", "任务来源字段「%s」不正确" % key)
            source[key] = value
    return source or None


def _cell(kind, source):
    cell = {"cell_type": kind, "id": secrets.token_hex(4), "metadata": {},
            "source": source.splitlines(True)}
    if kind == "code":
        cell.update(execution_count=None, outputs=[])
    return cell


def build_notebook(job_id, job_dir, request, snapshot, expected_hash, engine_sha256, benchmark=None):
    """Editable notebook that re-runs the exact same engine and snapshots."""
    intro = """# 回测 Notebook · {job}

- 标的：`{code}`　区间：`{start} ~ {end}`
- 规则：MA 快线 {fast} / 慢线 {slow} 交叉；信号收盘确认，下一交易日开盘成交
- 资金：{capital:,.0f} 元；佣金 {commission}bp（每边最低 5 元）、印花税 {stamp}bp（仅卖出）、滑点 {slip}bp
- 数据：{source}　前复权　截止 {asOf}　抓取 {retrieved}
- 数据快照 hash：`{data_hash}`
- 原始结果 hash：`{result_hash}`{benchmark_lines}

本 Notebook 由后端按本次 `request.json` 与固定数据快照生成，调用与后端**相同**的
`backend/backtest/engine.py`。运行后会重算并校验结果 hash；修改代码不会改动后端已保存的结果，
“另存新版本”会保留你的修改。""".format(
        job=job_id, code=request["code"], start=request["start"], end=request["end"],
        fast=request["fast"], slow=request["slow"], capital=request["capital"],
        commission=request["commissionBps"], stamp=request["stampDutyBps"], slip=request["slippageBps"],
        source=snapshot["source"], asOf=snapshot["asOf"], retrieved=snapshot["retrievedAt"],
        data_hash=snapshot["hash"], result_hash=expected_hash,
        benchmark_lines=(("\n- 指数基准：{name}（{adjustment}）　来源：{source}　截止 {as_of}\n"
                          "- 指数快照 hash：`{hash}`　共同比较区间：{first} ~ {last}").format(
            name=benchmark["name"], adjustment=benchmark["adjustment"], source=benchmark["source"],
            as_of=benchmark["asOf"], hash=benchmark["hash"],
            first=(benchmark.get("comparison") or benchmark["returned"])["start"]
            if benchmark.get("comparison") else benchmark["returned"]["first"],
            last=(benchmark.get("comparison") or benchmark["returned"])["end"]
            if benchmark.get("comparison") else benchmark["returned"]["last"]) if benchmark else ""))

    setup = '''import json, sys
from pathlib import Path

JOB_ID = "{job_id}"
EXPECTED_RESULT_HASH = "{expected_hash}"
DATA_HASH = "{data_hash}"
BENCHMARK_HASH = "{benchmark_hash}"
JOB_DIR = Path.cwd()
if not (JOB_DIR / "request.json").is_file():
    JOB_DIR = Path(r"{job_dir}")


def find_repo(start):
    for path in [start, *start.parents]:
        if (path / "backend" / "backtest" / "engine.py").is_file():
            return path
    return None


REPO = find_repo(JOB_DIR) or Path(r"{repo_dir}")
if not (REPO / "backend" / "backtest" / "engine.py").is_file():
    raise SystemExit("找不到 TradingAssistant 仓库；请从项目目录启动本 Notebook")
sys.path.insert(0, str(REPO))
from backend.backtest import engine as backtest_engine  # noqa: E402

request = json.loads((JOB_DIR / "request.json").read_text(encoding="utf-8"))
snapshot = json.loads((JOB_DIR / "data" / "daily.json").read_text(encoding="utf-8"))
assert snapshot["hash"] == DATA_HASH, "数据快照与生成时不一致"
benchmark = None
benchmark_path = JOB_DIR / "data" / "benchmark.json"
if benchmark_path.is_file():
    benchmark = json.loads(benchmark_path.read_text(encoding="utf-8"))
    assert benchmark["hash"] == BENCHMARK_HASH, "指数快照与生成时不一致"
result = backtest_engine.run(snapshot["bars"], request["params"],
                             data_hash=snapshot["hash"], request_digest=request["requestDigest"],
                             benchmark=benchmark)
print("job:", JOB_ID)
for key in ("totalReturn", "annualizedReturn", "maxDrawdown", "benchmarkReturn", "indexReturn",
            "returnDifferencePct", "tradeCount", "tradingDays"):
    if key in result["metrics"]:
        print(key, "=", result["metrics"][key])
'''.format(job_id=job_id, expected_hash=expected_hash, data_hash=snapshot["hash"],
             benchmark_hash=(benchmark or {}).get("hash", ""), job_dir=job_dir, repo_dir=ROOT)

    verify = '''import datetime

actual = result.get("resultHash") if isinstance(result, dict) else None
matches = actual == EXPECTED_RESULT_HASH
ran_at = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
payload = {
    "jobId": JOB_ID, "resultHash": actual, "matches": matches,
    "engine": result.get("engine") if isinstance(result, dict) else None,
    "dataHash": snapshot["hash"], "ranAt": ran_at,
}
if benchmark is not None:
    payload["benchmarkHash"] = benchmark["hash"]
(JOB_DIR / "notebook_run.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2),
                                           encoding="utf-8")
# Always capture the full run result so the product can import a user-edited run as a
# new experiment version. A changed result is still saved here before the hash check
# raises; the original backend result.json is never touched.
(JOB_DIR / "notebook_result.json").write_text(json.dumps({
    "schemaVersion": 1, "jobId": JOB_ID, "ranAt": ran_at,
    "dataHash": snapshot["hash"],
    "benchmarkHash": benchmark["hash"] if benchmark is not None else None,
    "matchesOriginal": matches, "result": result,
}, ensure_ascii=False, indent=2), encoding="utf-8")
print("expected:", EXPECTED_RESULT_HASH)
print("actual:  ", actual)
if not matches:
    raise AssertionError("Notebook 结果与后端保存的原始结果不一致；已保存本次结果，可在报告页导入为新的实验版本")
print("一致性校验通过，已将本次运行写入 notebook_run.json")
'''

    chart = '''from IPython.display import SVG, display

values = [point["equity"] for point in result["equity"]]
bench = [point["benchmark"] for point in result["equity"]]
index = [point.get("index") for point in result["equity"]]
series = [("策略净值", values, "#2675d9", "2"), ("同标的买入持有", bench, "#9aa4b2", "1.5")]
if index and all(value is not None for value in index):
    series.append(("指数基准", index, "#e0a23b", "1.5"))
all_values = [value for _, values_, _, _ in series for value in values_]
low, high = min(all_values), max(all_values)
span = max(high - low, 1e-9)


def points(series):
    return " ".join(
        "{:.1f},{:.1f}".format(20 + i * 760 / max(1, len(series) - 1), 220 - (value - low) / span * 180)
        for i, value in enumerate(series))


text = " / ".join(name for name, _, _, _ in series)
lines = "".join(
    '<polyline points="' + points(values_) + '" fill="none" stroke="' + color + '" stroke-width="' + width + '"/>'
    for _, values_, color, width in series)
display(SVG(
    '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="250">'
    '<text x="20" y="18" font-size="12">' + text + '</text>' + lines + '</svg>'))
'''

    trades = '''if result["trades"]:
    print("{:<12}{:>10}{:>12}{:>10}{:>8}{:>10}".format("买入日", "买入价", "卖出日", "卖出价", "股数", "收益"))
    for trade in result["trades"]:
        print("{:<12}{:>10.2f}{:>12}{:>10.2f}{:>8}{:>9.2%}".format(
            trade["entryDate"], trade["entryPrice"], trade["exitDate"], trade["exitPrice"],
            trade["shares"], trade["returnPct"]))
else:
    print("区间内没有完成一笔交易")
if result["openPosition"]:
    print("期末仍持仓：", result["openPosition"])
'''

    return {"nbformat": 4, "nbformat_minor": 5,
            "metadata": {
                "kernelspec": {"display_name": "Python 3 (ipykernel)", "language": "python", "name": "python3"},
                "language_info": {"name": "python"},
                "tradingassistant": {"jobId": job_id, "schemaVersion": SCHEMA_VERSION,
                                     "requestDigest": request["requestDigest"], "dataHash": snapshot["hash"],
                                     "expectedResultHash": expected_hash, "engine": backtest_engine.ENGINE,
                                     "engineSha256": engine_sha256, "demo": False,
                                     "benchmark": ({"id": benchmark["id"], "hash": benchmark["hash"]}
                                                   if benchmark else None)},
            },
            "cells": [_cell("markdown", intro), _cell("code", setup), _cell("code", verify),
                      _cell("code", chart), _cell("code", trades)]}


def engine_sha256():
    try:
        return _sha256_bytes(Path(backtest_engine.__file__).read_bytes())
    except OSError:
        return ""


class Store:
    """Filesystem job store under .cache/backtests/<jobId>/."""

    def __init__(self, root, fetcher=fetch_daily, runner=None, now=_now, benchmark_fetcher=None):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.fetcher = fetcher
        self.benchmark_fetcher = benchmark_fetcher or benchmarks.fetch_daily
        self.now = now
        self._lock = threading.Lock()
        self._runner = runner
        self.recover_interrupted()

    def job_dir(self, job_id):
        if not JOB_ID.fullmatch(str(job_id)):
            raise JobError(400, "INVALID_INPUT", "回测编号格式不正确")
        return self.root / job_id

    def recover_interrupted(self):
        for path in sorted(self.root.iterdir()) if self.root.is_dir() else []:
            if not path.is_dir() or not JOB_ID.fullmatch(path.name):
                continue
            manifest = _read_json(path / "manifest.json")
            if not manifest or manifest.get("state") not in ("queued", "running"):
                continue
            with self._lock:
                manifest.update(state="failed", updatedAt=self.now(),
                                error={"code": "INTERRUPTED", "message": "服务重启，任务未完成；可按原参数重新创建"})
                _write_json(path / "manifest.json", manifest)
            self._log(path, "服务重启：遗留任务标记为 interrupted")

    def _load(self, job_id):
        directory = self.job_dir(job_id)
        manifest = _read_json(directory / "manifest.json")
        request = _read_json(directory / "request.json")
        if not manifest or not request:
            raise JobError(404, "JOB_NOT_FOUND", "没有这个回测任务")
        return directory, manifest, request

    def _live_notebook(self, directory, job):
        """Refresh the working-copy status without touching the immutable manifest.

        JupyterLab saves edits to strategy.ipynb; the manifest keeps the hashes of the
        original run, so the working hash must be recomputed when reporting status.
        """
        notebook = job.get("notebook")
        path = directory / "strategy.ipynb"
        if not isinstance(notebook, dict) or not path.is_file():
            return job
        live = _sha256_bytes(path.read_bytes())
        job["notebook"] = dict(notebook, workingSha256=live,
                               modified=live != notebook.get("originalSha256"))
        return job

    def get(self, job_id):
        directory, manifest, request = self._load(job_id)
        result = _read_json(directory / "result.json") if manifest.get("state") == "succeeded" else None
        return self._live_notebook(directory, public_job(manifest, request, result))

    def list(self, limit=50):
        items = []
        for path in self.root.iterdir() if self.root.is_dir() else []:
            if not path.is_dir() or not JOB_ID.fullmatch(path.name):
                continue
            manifest = _read_json(path / "manifest.json")
            request = _read_json(path / "request.json")
            if not manifest or not request:
                continue
            result = _read_json(path / "result.json") if manifest.get("state") == "succeeded" else None
            items.append(self._live_notebook(path, public_job(manifest, request, result)))
        items.sort(key=lambda job: job.get("createdAt") or "", reverse=True)
        return items[:max(1, min(int(limit or 50), 200))]

    def result(self, job_id, version=None):
        directory, manifest, request = self._load(job_id)
        if manifest.get("state") != "succeeded":
            raise JobError(409, "JOB_NOT_SUCCEEDED", "任务尚未成功完成，暂无回测结果")
        selected = "v1" if version in (None, "", "original") else str(version)
        if selected != "v1":
            experiment = next((item for item in experiment_versions(manifest)
                               if item.get("version") == selected), None)
            if not experiment:
                raise JobError(404, "EXPERIMENT_NOT_FOUND", "没有这个实验版本")
            payload = _read_json(directory / experiment["result"])
            if not payload:
                raise JobError(409, "JOB_NOT_SUCCEEDED", "该实验版本结果文件缺失")
        else:
            payload = _read_json(directory / "result.json")
            if not payload:
                raise JobError(409, "JOB_NOT_SUCCEEDED", "结果文件缺失")
        job = public_job(manifest, request, payload)
        job["selectedVersion"] = selected
        return self._live_notebook(directory, job), payload

    def notebook_path(self, job_id, version="original"):
        directory, manifest, _request = self._load(job_id)
        if not manifest.get("notebook"):
            raise JobError(404, "NOTEBOOK_NOT_FOUND", "这次回测暂无 Notebook")
        if version in ("original", "", None, "v1"):
            # v1 is recorded as the original run; it has no separate copy.
            path = directory / "original" / "strategy.ipynb"
        elif version == "current":
            path = directory / "strategy.ipynb"
        elif re.fullmatch(r"v[0-9]{1,3}", str(version)):
            path = directory / "versions" / str(version) / "strategy.ipynb"
        else:
            raise JobError(400, "INVALID_INPUT", "Notebook 版本不正确")
        if not path.is_file():
            raise JobError(404, "NOTEBOOK_NOT_FOUND", "该 Notebook 版本不存在")
        return path

    def save_version(self, job_id, note=""):
        directory, manifest, request = self._load(job_id)
        working = directory / "strategy.ipynb"
        if not working.is_file() or not manifest.get("notebook"):
            raise JobError(404, "NOTEBOOK_NOT_FOUND", "这次回测暂无 Notebook")
        versions = (manifest.get("notebook") or {}).get("versions") or []
        version = "v%d" % (len(versions) + 1)
        target = directory / "versions" / version / "strategy.ipynb"
        target.parent.mkdir(parents=True, exist_ok=True)
        data = working.read_bytes()
        target.write_bytes(data)
        entry = {"version": version, "sha256": _sha256_bytes(data), "savedAt": self.now(),
                 "note": str(note or "")[:200]}
        with self._lock:
            manifest["notebook"].setdefault("versions", []).append(entry)
            manifest["updatedAt"] = self.now()
            _write_json(directory / "manifest.json", manifest)
        self._log(directory, "保存 Notebook 新版本 %s" % version)
        return public_job(manifest, request)

    def import_experiment(self, job_id):
        """Import the current working Notebook's captured run as a new experiment version.

        The user runs the edited Notebook in Lab; execution stays in Jupyter, this method
        only freezes the current Notebook and its captured result under versions/vN.
        """
        directory, manifest, request = self._load(job_id)
        if manifest.get("state") != "succeeded":
            raise JobError(409, "JOB_NOT_SUCCEEDED", "任务尚未成功完成，不能保存实验版本")
        working = directory / "strategy.ipynb"
        if not working.is_file() or not manifest.get("notebook"):
            raise JobError(404, "NOTEBOOK_NOT_FOUND", "这次回测暂无 Notebook")
        run = _read_json(directory / "notebook_result.json")
        if not run:
            raise JobError(409, "NOTEBOOK_RUN_NOT_FOUND",
                           "没有找到本次 Notebook 运行结果：请先在 Lab 打开该任务 Notebook，"
                           "运行含结果计算的单元格后再保存；旧任务需要重新创建后生成的 Notebook")
        if run.get("jobId") != job_id:
            raise JobError(400, "INVALID_RUN_RESULT", "Notebook 运行结果不属于这个任务")
        result = run.get("result")
        required_metrics = ("totalReturn", "annualizedReturn", "maxDrawdown", "benchmarkReturn",
                            "tradeCount", "winRate", "exposureDays", "finalEquity")
        if (not isinstance(result, dict) or not isinstance(result.get("metrics"), dict)
                or not isinstance(result.get("equity"), list) or not isinstance(result.get("trades"), list)
                or not result["equity"] or not all(isinstance(result["metrics"].get(key), (int, float))
                                                  for key in required_metrics)):
            raise JobError(400, "INVALID_RUN_RESULT",
                           "Notebook 结果缺少指标/净值/成交结构；请保留产品 Notebook 的结果结构")
        data_hash = (manifest.get("data") or {}).get("hash")
        if run.get("dataHash") != data_hash:
            raise JobError(409, "DATA_HASH_MISMATCH",
                           "Notebook 运行使用的数据快照与本任务不一致，请从本任务目录重新运行")
        benchmark = manifest.get("benchmark") or None
        if benchmark and run.get("benchmarkHash") != benchmark.get("hash"):
            raise JobError(409, "BENCHMARK_HASH_MISMATCH",
                           "Notebook 运行使用的指数快照与本任务不一致，请从本任务目录重新运行")
        data = working.read_bytes()
        notebook_sha = _sha256_bytes(data)
        original_sha = (manifest.get("notebook") or {}).get("originalSha256")
        matches_original = run.get("matchesOriginal")
        if notebook_sha == original_sha and matches_original is True:
            raise JobError(409, "NOTEBOOK_UNCHANGED",
                           "当前 Notebook 与原始版本一致；请先修改代码并在 Lab 运行，再保存为新实验版本")
        if not isinstance(result.get("resultHash"), str) or not result["resultHash"]:
            result["resultHash"] = backtest_engine.digest(result)

        with self._lock:
            manifest = self._manifest(directory)
            experiments = experiment_versions(manifest)
            for existing in experiments:
                if (existing.get("notebookSha256") == notebook_sha
                        and existing.get("sourceRanAt") == run.get("ranAt")):
                    version = existing["version"]
                    job = public_job(manifest, request, result)
                    job["selectedVersion"] = version
                    return self._live_notebook(directory, job), existing
            versions = (manifest.get("notebook") or {}).get("versions") or []
            version = "v%d" % (len(versions) + 1)
            target = directory / "versions" / version
            target.mkdir(parents=True, exist_ok=True)
            (target / "strategy.ipynb").write_bytes(data)
            _write_json(target / "result.json", result)
            entry = {"version": version, "label": "自定义代码 " + version, "customCode": True,
                     "result": "versions/%s/result.json" % version,
                     "resultHash": result["resultHash"], "notebookSha256": notebook_sha,
                     "dataHash": data_hash,
                     "benchmarkHash": (benchmark or {}).get("hash"),
                     "matchesOriginal": matches_original is True,
                     "sourceRanAt": run.get("ranAt"), "importedAt": self.now()}
            _write_json(target / "run.json", dict(entry, jobId=job_id))
            notebook_entry = {"version": version, "sha256": notebook_sha, "savedAt": self.now(),
                              "note": "自定义代码运行结果", "experiment": True}
            manifest.setdefault("notebook", {}).setdefault("versions", []).append(notebook_entry)
            experiments.append(entry)
            manifest["experiments"] = experiments
            manifest["updatedAt"] = self.now()
            _write_json(directory / "manifest.json", manifest)
        self._log(directory, "导入 Notebook 运行结果为实验版本 %s（%s）" % (version, result["resultHash"][:12]))
        job = public_job(manifest, request, result)
        job["selectedVersion"] = version
        return self._live_notebook(directory, job), entry

    def lab_descriptor(self, job_id, version="original"):
        directory, manifest, _request = self._load(job_id)
        notebook = manifest.get("notebook") or {}
        if not notebook:
            return None
        selected = str(version or "original")
        experiment = None
        if selected not in ("original", "", "v1", "working", "current"):
            if not re.fullmatch(r"v[0-9]{1,3}", selected):
                raise JobError(400, "INVALID_INPUT", "Notebook 版本不正确")
            experiment = next((item for item in experiment_versions(manifest)
                               if item.get("version") == selected), None)
            if not experiment:
                raise JobError(404, "EXPERIMENT_NOT_FOUND", "没有这个实验版本")
            path = directory / "versions" / selected / "strategy.ipynb"
            if not path.is_file():
                raise JobError(404, "NOTEBOOK_NOT_FOUND", "该实验版本的 Notebook 不存在")
            data = path.read_bytes()
            sha = _sha256_bytes(data)
            return {
                "status": "ready", "backtestId": job_id, "demo": False,
                "launchUrl": "/jupyter/lab/tree/%s/versions/%s/strategy.ipynb" % (quote(job_id), selected),
                "notebook": {"path": "%s/versions/%s/strategy.ipynb" % (job_id, selected), "format": "ipynb",
                             "version": selected, "sha256": sha, "workingSha256": sha,
                             "modified": False, "expectedResultHash": experiment.get("resultHash")},
                "dataHash": (manifest.get("data") or {}).get("hash"),
                "benchmarkHash": (manifest.get("benchmark") or {}).get("hash"),
                "resultHash": experiment.get("resultHash"),
                "environmentId": (manifest.get("versions") or {}).get("environment"),
            }
        if not (directory / "strategy.ipynb").is_file():
            return None
        working = (directory / "strategy.ipynb").read_bytes()
        return {
            "status": "ready", "backtestId": job_id, "demo": False,
            "launchUrl": "/jupyter/lab/tree/%s/strategy.ipynb" % quote(job_id),
            "notebook": {"path": "%s/strategy.ipynb" % job_id, "format": "ipynb",
                         "version": "original" if _sha256_bytes(working) == notebook.get("originalSha256") else "working",
                         "sha256": notebook.get("originalSha256"),
                         "workingSha256": _sha256_bytes(working),
                         "modified": _sha256_bytes(working) != notebook.get("originalSha256"),
                         "expectedResultHash": notebook.get("expectedResultHash")},
            "dataHash": (manifest.get("data") or {}).get("hash"),
            "benchmarkHash": (manifest.get("benchmark") or {}).get("hash"),
            "resultHash": manifest.get("resultHash"),
            "environmentId": (manifest.get("versions") or {}).get("environment"),
        }

    def create(self, payload):
        if not isinstance(payload, dict):
            raise JobError(400, "INVALID_INPUT", "请求内容需为对象")
        client_id = payload.get("clientRequestId")
        if client_id is not None and (not isinstance(client_id, str) or not CLIENT_ID.fullmatch(client_id)):
            raise JobError(400, "INVALID_INPUT", "clientRequestId 需为 8～64 位字母数字")
        source = clean_source(payload.get("source"))
        try:
            params = backtest_engine.normalize_params(
                {key: value for key, value in payload.items() if key != "source"})
        except backtest_engine.BacktestInputError as exc:
            raise JobError(400, exc.code, exc.message) from exc
        request_digest = backtest_engine.digest(params)
        index = _read_json(self.root / "index.json", {}) or {}
        if client_id:
            existing = index.get(client_id)
            if existing:
                if existing.get("digest") != request_digest:
                    raise JobError(409, "REQUEST_CONFLICT", "同一 clientRequestId 已用于不同参数；请换一个新的编号")
                try:
                    job = self.get(existing["jobId"])
                except JobError:
                    index.pop(client_id, None)
                else:
                    job["replayed"] = True
                    return job
        job_id = "bt_" + secrets.token_hex(6)
        created = self.now()
        request = {"schemaVersion": SCHEMA_VERSION, "jobId": job_id, "clientRequestId": client_id or "",
                   "requestDigest": request_digest, "createdAt": created, "params": params,
                   "source": source,
                   "code": params["code"], "start": params["start"], "end": params["end"],
                   "fast": params["fast"], "slow": params["slow"], "capital": params["capital"],
                   "commissionBps": params["commissionBps"], "stampDutyBps": params["stampDutyBps"],
                   "slippageBps": params["slippageBps"], "strategy": params["strategy"],
                   "benchmark": params.get("benchmark")}
        manifest = {
            "schemaVersion": SCHEMA_VERSION, "jobId": job_id, "clientRequestId": client_id or "",
            "requestDigest": request_digest, "state": "queued", "createdAt": created, "updatedAt": created,
            "startedAt": None, "finishedAt": None, "cancelRequestedAt": None,
            "versions": {"engine": backtest_engine.ENGINE, "engineSha256": engine_sha256(),
                         "notebookSchema": SCHEMA_VERSION, "environment": "project-lab-v1",
                         "dataHash": None},
            "notebook": None, "data": None, "resultHash": None, "error": None,
        }
        directory = self.root / job_id
        directory.mkdir(parents=True, exist_ok=False)
        _write_json(directory / "request.json", request)
        _write_json(directory / "manifest.json", manifest)
        if client_id:
            index[client_id] = {"jobId": job_id, "digest": request_digest}
            _write_json(self.root / "index.json", index)
        self._log(directory, "任务已创建（queued），参数摘要 %s" % request_digest[:12])
        job = public_job(manifest, request)
        job["replayed"] = False
        self._start(job_id)
        return job

    def _start(self, job_id):
        if self._runner is not None:
            self._runner(job_id)
            return
        threading.Thread(target=self._run, args=(job_id,), name="backtest-" + job_id, daemon=True).start()

    def _manifest(self, directory):
        manifest = _read_json(directory / "manifest.json")
        if not manifest:
            raise JobError(404, "JOB_NOT_FOUND", "任务记录缺失")
        return manifest

    def _update(self, directory, **changes):
        with self._lock:
            manifest = self._manifest(directory)
            manifest.update(changes)
            manifest["updatedAt"] = self.now()
            _write_json(directory / "manifest.json", manifest)
            return manifest

    def _log(self, directory, line):
        try:
            with (directory / "run.log").open("a", encoding="utf-8") as handle:
                handle.write("[%s] %s\n" % (self.now(), line))
        except OSError:
            pass

    def _cancelled(self, directory):
        return bool(self._manifest(directory).get("cancelRequestedAt"))

    def _fail(self, directory, code, message):
        self._log(directory, "失败：%s %s" % (code, message))
        self._update(directory, state="failed", finishedAt=self.now(),
                     error={"code": code, "message": message})

    def _run(self, job_id):
        directory = self.root / job_id
        try:
            manifest = self._update(directory, state="running", startedAt=self.now())
            request = _read_json(directory / "request.json") or {}
            params = request["params"]
            if self._cancelled(directory):
                return self._update(directory, state="cancelled", finishedAt=self.now())
            self._log(directory, "开始取数：%s %s ~ %s" % (params["code"], params["start"], params["end"]))
            try:
                bars = self.fetcher(params["code"], params["start"], params["end"])
            except DataError as exc:
                return self._fail(directory, exc.code, exc.message)
            except Exception as exc:  # network adapters must not become fake results
                return self._fail(directory, "DATA_UNAVAILABLE", "行情读取失败（%s）" % type(exc).__name__)
            if self._cancelled(directory):
                return self._update(directory, state="cancelled", finishedAt=self.now())
            snapshot = snapshot_document(params["code"], bars)
            (directory / "data").mkdir(exist_ok=True)
            _write_json(directory / "data" / "daily.json", snapshot)
            retrieved = self.now()
            in_range = [bar["date"] for bar in bars if params["start"] <= bar["date"] <= params["end"]]
            meta = {"schemaVersion": SCHEMA_VERSION, "code": params["code"], "adjustment": "qfq",
                    "source": SOURCE, "sourceUrl": SOURCE_URL, "hash": snapshot["hash"],
                    "fields": snapshot["fields"], "contractVersion": snapshot["contractVersion"],
                    "requested": {"start": params["start"], "end": params["end"]},
                    "returned": {"first": bars[0]["date"], "last": bars[-1]["date"],
                                 "inRangeBars": len(in_range)},
                    "retrievedAt": retrieved, "asOf": bars[-1]["date"], "barCount": len(bars)}
            _write_json(directory / "data" / "snapshot.json", meta)
            self._log(directory, "快照完成：%d 条，区间内 %d 条，hash %s" % (len(bars), len(in_range), snapshot["hash"][:12]))

            benchmark_snapshot = benchmark_meta = index_bars = None
            if params.get("benchmark"):
                try:
                    option = benchmarks.get(params["benchmark"])
                except benchmarks.BenchmarkError as exc:
                    return self._fail(directory, exc.code, exc.message)
                self._log(directory, "开始取指数基准：%s %s ~ %s" % (option["name"], params["start"], params["end"]))
                try:
                    index_bars = self.benchmark_fetcher(option["id"], params["start"], params["end"])
                except (DataError, benchmarks.BenchmarkError) as exc:
                    return self._fail(directory, exc.code, exc.message)
                except Exception as exc:  # network adapters must not become fake values
                    return self._fail(directory, "DATA_UNAVAILABLE",
                                      "指数基准读取失败（%s）" % type(exc).__name__)
                if self._cancelled(directory):
                    return self._update(directory, state="cancelled", finishedAt=self.now())
                benchmark_snapshot = benchmarks.snapshot_document(
                    option, index_bars, self.now(), params["start"], params["end"])
                _write_json(directory / "data" / "benchmark.json", benchmark_snapshot)
                benchmark_meta = {key: value for key, value in benchmark_snapshot.items()
                                  if key != "bars"}
                self._log(directory, "指数基准快照完成：%d 条，hash %s" % (
                    len(index_bars), benchmark_snapshot["hash"][:12]))

            try:
                result = backtest_engine.run(
                    bars, params, data_hash=snapshot["hash"],
                    request_digest=request["requestDigest"],
                    benchmark=benchmark_snapshot)
            except backtest_engine.BacktestInputError as exc:
                return self._fail(directory, exc.code, exc.message)
            if self._cancelled(directory):
                return self._update(directory, state="cancelled", finishedAt=self.now())
            if benchmark_meta and result.get("comparison"):
                benchmark_meta["comparison"] = result["comparison"]

            _write_json(directory / "result.json", result)
            if "index" in result:
                self._write_csv(directory / "equity.csv", ("date", "equity", "benchmark", "index"),
                                [(point["date"], point["equity"], point["benchmark"], point.get("index"))
                                 for point in result["equity"]])
            else:
                self._write_csv(directory / "equity.csv", ("date", "equity", "benchmark"),
                                [(point["date"], point["equity"], point["benchmark"]) for point in result["equity"]])
            self._write_csv(directory / "trades.csv",
                            ("entryDate", "entryPrice", "exitDate", "exitPrice", "shares", "holdDays", "pnl", "returnPct"),
                            [[trade[key] for key in ("entryDate", "entryPrice", "exitDate", "exitPrice",
                                                     "shares", "holdDays", "pnl", "returnPct")]
                             for trade in result["trades"]])

            notebook = build_notebook(job_id, directory, request, meta, result["resultHash"],
                                      engine_sha256(), benchmark=benchmark_meta)
            text = json.dumps(notebook, ensure_ascii=False, indent=1)
            original = directory / "original" / "strategy.ipynb"
            original.parent.mkdir(parents=True, exist_ok=True)
            original.write_text(text, encoding="utf-8")
            working = directory / "strategy.ipynb"
            if not working.exists():
                working.write_text(text, encoding="utf-8")
            versions = {**manifest["versions"], "dataHash": snapshot["hash"]}
            if benchmark_meta:
                versions["benchmarkHash"] = benchmark_meta["hash"]
            self._update(directory, state="succeeded", finishedAt=self.now(),
                         versions=versions, data=meta, benchmark=benchmark_meta,
                         resultHash=result["resultHash"],
                         notebook={"original": "original/strategy.ipynb", "working": "strategy.ipynb",
                                   "originalSha256": _sha256_bytes(original.read_bytes()),
                                   "workingSha256": _sha256_bytes(working.read_bytes()),
                                   "expectedResultHash": result["resultHash"],
                                   "versions": [{"version": "v1", "sha256": _sha256_bytes(original.read_bytes()),
                                                 "savedAt": self.now(), "note": "本次运行生成的原始版本"}]})
            self._log(directory, "完成：%d 笔交易，结果 hash %s" % (len(result["trades"]), result["resultHash"][:12]))
        except Exception:
            detail = traceback.format_exc(limit=3)
            try:
                manifest = self._manifest(directory)
                if manifest.get("state") in TERMINAL:
                    return
                self._log(directory, "内部错误：" + detail.strip().splitlines()[-1])
                self._update(directory, state="failed", finishedAt=self.now(),
                             error={"code": "INTERNAL_ERROR", "message": "回测执行失败；详情见运行日志"})
            except Exception:
                pass

    def _write_csv(self, path, header, rows):
        with path.open("w", encoding="utf-8", newline="") as handle:
            writer = csv.writer(handle)
            writer.writerow(header)
            writer.writerows(rows)

    def cancel(self, job_id):
        directory, manifest, request = self._load(job_id)
        if manifest.get("state") in TERMINAL:
            return public_job(manifest, request)
        manifest = self._update(directory, cancelRequestedAt=self.now())
        self._log(directory, "收到取消请求")
        return public_job(manifest, request)
