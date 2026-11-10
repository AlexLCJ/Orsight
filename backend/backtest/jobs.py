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
import shutil
import sys
import threading
import traceback
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen

from backend.backtest import engine as backtest_engine
from backend.backtest import ledger as ledger_module
from backend.backtest import program_runner as workbench_runner
from backend.backtest import strategy_store as workbench_strategies
from backend.data import benchmarks
from backend.paths import ROOT
from backend.runtime import execution as managed_execution

SCHEMA_VERSION = 1
JOB_ID = re.compile(r"^bt_[0-9a-f]{12}$")
CLIENT_ID = re.compile(r"^[A-Za-z0-9._:-]{8,64}$")
TERMINAL = {"succeeded", "failed", "cancelled"}
WORKBENCH_KIND = "workbench"
WORKBENCH_ENGINE = "workbench_v1"
WORKBENCH_SCHEMA_VERSION = 1
WORKBENCH_TIMEOUT_SECONDS = 60
WORKBENCH_MAX_SOURCE_BYTES = workbench_strategies.MAX_SOURCE_BYTES
WORKBENCH_LIMITS = {
    "cpuSeconds": WORKBENCH_TIMEOUT_SECONDS + 5,
    "addressSpaceMb": 1024,
    "fileSizeMb": 64,
    "openFiles": 64,
}
WORKBENCH_PARAM_KEYS = {"code", "start", "end", "capital", "commissionBps",
                        "stampDutyBps", "slippageBps", "benchmark"}
WORKBENCH_CONFIRMATION_KEYS = {"sourceVersionId", "codeSha256", "paramsDigest"}
WORKBENCH_DEFAULT_EXECUTION = {"capital": 1000000, "commissionBps": 3,
                               "stampDutyBps": 5, "slippageBps": 2}
WORKBENCH_STAGES = ("queued", "fetching", "running_strategy", "writing", "published",
                    "failed", "cancelled")
WORKBENCH_LEDGER_KEYS = ("fills", "positions", "equity", "decisions", "symbolSummary",
                         "completedTrades")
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


def legacy_availability(benchmark=False):
    """Old fixed-engine results have no ledger; never return empty arrays as "zero fills"."""
    return {
        "ledger": False, "fills": False, "positions": False, "equity": False,
        "decisions": False, "symbolSummary": False, "completedTrades": False,
        "source": False, "notebookExport": True, "exportCsv": False,
        "benchmark": bool(benchmark),
        "message": "此历史版本由固定 ma_cross_v1 引擎运行，未记录逐笔成交/持仓快照/策略决策日志；"
                   "原有净值、往返交易与 Notebook 仍可查看，需要新账本请按原配置重新运行。",
    }


def pending_workbench_availability(reason, benchmark=False):
    return {
        "ledger": False, "fills": False, "positions": False, "equity": False,
        "decisions": False, "symbolSummary": False, "completedTrades": False,
        "source": True, "notebookExport": False, "exportCsv": False,
        "benchmark": bool(benchmark), "message": reason,
    }


def published_workbench_availability(benchmark=False):
    return {
        "ledger": True, "fills": True, "positions": True, "equity": True,
        "decisions": True, "symbolSummary": True, "completedTrades": True,
        "source": True, "notebookExport": True, "exportCsv": True,
        "benchmark": bool(benchmark), "message": "",
    }


def _stage_for_state(state):
    return {
        "queued": "queued", "running": "running", "succeeded": "published",
        "failed": "failed", "cancelled": "cancelled",
    }.get(state, state or "")


def _public_strategy(strategy):
    if not isinstance(strategy, dict):
        return None
    return {
        "strategyId": strategy.get("strategyId"),
        "name": strategy.get("name") or "",
        "version": strategy.get("version"),
        "sourceVersionId": strategy.get("sourceVersionId"),
        "codeSha256": strategy.get("codeSha256"),
        "createdAt": strategy.get("createdAt"),
    }


def experiment_versions(manifest):
    """Original run plus any imported user-edited Notebook results."""
    if manifest.get("kind") == WORKBENCH_KIND:
        # Workbench runs are identified by their saved strategy source version; the
        # exported Notebook is an advanced-research artifact, not a new experiment.
        return []
    experiments = manifest.get("experiments")
    if isinstance(experiments, list) and experiments:
        return experiments
    if manifest.get("state") != "succeeded":
        return []
    return [{"version": "v1", "label": "原始版本", "customCode": False,
             "resultHash": manifest.get("resultHash"),
             "createdAt": manifest.get("finishedAt") or manifest.get("createdAt")}]


def public_job(manifest, request, result=None):
    kind = manifest.get("kind") or "fixed"
    strategy = manifest.get("strategy") or request.get("strategy")
    availability = manifest.get("availability") or (
        legacy_availability() if kind != WORKBENCH_KIND
        else pending_workbench_availability("运行完成后提供账本"))
    job = {
        "jobId": manifest["jobId"], "state": manifest["state"], "demo": False,
        "kind": kind,
        "stage": manifest.get("stage") or _stage_for_state(manifest.get("state")),
        "strategy": _public_strategy(strategy),
        "availability": availability,
        "hasLedger": bool(availability.get("ledger")),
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

    def __init__(self, root, fetcher=fetch_daily, runner=None, now=_now, benchmark_fetcher=None,
                 strategy_store=None, workbench_timeout=WORKBENCH_TIMEOUT_SECONDS):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.fetcher = fetcher
        self.benchmark_fetcher = benchmark_fetcher or benchmarks.fetch_daily
        self.now = now
        self._lock = threading.Lock()
        self._runner = runner
        self.workbench_timeout = int(workbench_timeout)
        self.strategies = strategy_store or workbench_strategies.StrategyStore(
            self.root / "workbench" / "strategies")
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

    def market_snapshot(self, job_id):
        """Serve the exact daily bars used by this run, never today's quote history."""
        directory, manifest, request = self._load(job_id)
        snapshot = _read_json(directory / "data" / "daily.json")
        if not isinstance(snapshot, dict) or not isinstance(snapshot.get("bars"), list):
            raise JobError(404, "SNAPSHOT_NOT_FOUND", "此回测未保存可读取的行情快照")
        actual = snapshot_document(snapshot.get("code"), snapshot["bars"])["hash"]
        expected = (manifest.get("data") or {}).get("hash")
        if actual != snapshot.get("hash") or (expected and actual != expected):
            raise JobError(409, "SNAPSHOT_HASH_MISMATCH", "行情快照与回测记录不一致，无法展示买卖复盘")
        params = request.get("params") or {}
        start, end = params.get("start", ""), params.get("end", "9999-12-31")
        return {"jobId": job_id, "code": snapshot.get("code"), "adjustment": "qfq",
                "hash": actual, "range": {"start": start, "end": end},
                "bars": [bar for bar in snapshot["bars"] if start <= bar["date"] <= end]}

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
        if manifest.get("kind") == WORKBENCH_KIND:
            raise JobError(409, "WORKBENCH_NOTEBOOK_EXPORT",
                           "工作台任务的 Notebook 是可复算的导出格式；策略版本请在工作台保存新版本后重新运行")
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
        if manifest.get("kind") == WORKBENCH_KIND:
            raise JobError(409, "WORKBENCH_NOTEBOOK_EXPORT",
                           "工作台任务的 Notebook 是可复算的导出格式；请在工作台保存策略新版本后重新运行，"
                           "不能把导出的 Notebook 运行结果导入为工作台结果")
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
        with self._lock:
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
            if request.get("kind") == WORKBENCH_KIND:
                return self._run_workbench(directory, manifest, request)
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

    # -- workbench: saved-source runs, ledger artifacts, exports ------------------
    def workbench_status(self):
        """Machine-readable capability/limit description for GET /api/backtest/workbench/status."""
        default = self.strategies.ensure_default()
        versions = default.get("versions") or []
        latest = versions[-1] if versions else {}
        return {
            "schemaVersion": WORKBENCH_SCHEMA_VERSION,
            "kind": WORKBENCH_KIND,
            "engine": WORKBENCH_ENGINE,
            "available": True,
            "message": "工作台按保存的不可变策略源代码版本执行；校验通过不代表任务成功或收益有效。",
            "execution": {
                "mode": "subprocess",
                "program": "backend/backtest/program_runner.py",
                "launch": "backend/runtime/execution.py",
                "launchedOutsideWebProcess": True,
                "timeoutSeconds": self.workbench_timeout,
                "environment": "白名单：PATH/LANG/LC_ALL/TMPDIR/PYTHON*（固定值）；"
                               "不传入任何 API 密钥、会话、模型配置或用户凭据",
                "resourceLimits": {
                    "cpuSeconds": self.workbench_timeout + 5,
                    "addressSpaceMb": WORKBENCH_LIMITS["addressSpaceMb"],
                    "fileSizeMb": WORKBENCH_LIMITS["fileSizeMb"],
                    "openFiles": WORKBENCH_LIMITS["openFiles"],
                },
                "processGroup": "POSIX 独立会话/进程组；超时或取消时整组 SIGTERM 后 SIGKILL",
                "workingDirectory": "任务目录 .cache/backtests/<jobId>/",
                "network": "未做操作系统级网络隔离；策略代码不提供网络 API，"
                           "socket/os/subprocess 等导入与调用会被校验拒绝",
                "filesystem": "未做文件系统沙箱；策略代码不提供文件 API（open 等被拒绝），"
                              "子进程 cwd 固定为任务目录",
                "note": "本地单用户实用约束，不是敌对代码安全沙箱；不要用它运行来源不可信的代码。",
            },
            "sandboxBoundary": [
                "用户源代码只在 Web 进程之外的独立 Python 子进程执行，Web 进程不调用 exec/eval 运行用户代码。",
                "静态校验（compile + AST）拒绝文件、网络、进程、动态执行与双下划线访问；"
                "子进程 builtins 同样被裁剪作为纵深防御。",
                "环境变量白名单不含任何密钥；超时/取消/资源限制由父进程与 POSIX rlimit 共同约束。",
                "没有操作系统级文件/网络隔离，也没有容器或虚拟机；这是本地实用约束，不是敌对代码沙箱。",
                "策略决策与成交由账本引擎按日线语义记录；Notebook 只是可复算的导出格式。",
            ],
            "allowedImports": sorted(workbench_strategies.ALLOWED_IMPORTS),
            "bannedCalls": sorted(workbench_strategies.BANNED_CALLS),
            "maxSourceBytes": WORKBENCH_MAX_SOURCE_BYTES,
            "template": {
                "strategyId": default.get("strategyId"),
                "sourceVersionId": latest.get("sourceVersionId"),
                "name": default.get("name") or workbench_strategies.DEFAULT_STRATEGY_NAME,
                "code": latest.get("code") or workbench_strategies.DEFAULT_TEMPLATE,
                "paramsDefaults": latest.get("paramsDefaults") or workbench_strategies.DEFAULT_PARAMS,
            },
            "validation": {
                "syntax": "compile 后报告行列",
                "interface": "必须定义 on_bar(ctx)（一个参数、同步函数）",
                "imports": "只允许白名单模块",
                "paramsSync": "STRATEGY_PARAMS 为字面量 dict 时可与参数表单双向同步",
                "disclaimer": "校验通过只代表语法/接口检查通过，不代表任务能成功或策略有效。",
            },
            "costModel": {
                "lot": ledger_module.LOT,
                "minCommission": ledger_module.MIN_COMMISSION,
                "commission": "每边 bps，最低 5 元",
                "stampDuty": "仅卖出收取 bps",
                "slippage": "计入成交价并单独记录金额，不重复扣现金",
                "timePrecision": "day（收盘确认、下一交易日开盘成交，不虚构秒级时间）",
            },
            "executionDefaults": dict(WORKBENCH_DEFAULT_EXECUTION),
            "notebookExport": True,
            "limits": list(ledger_module.LIMITS),
            "dataContract": backtest_engine.data_contract(),
        }

    def _write_workbench_source(self, directory, frozen):
        target = directory / "workbench" / "source.py"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(frozen["code"], encoding="utf-8")
        if hashlib.sha256(target.read_bytes()).hexdigest() != frozen["codeSha256"]:
            raise JobError(500, "SOURCE_HASH_MISMATCH", "冻结源代码写入后摘要不一致")

    def create_workbench(self, payload):
        """Create kind="workbench" job: frozen saved version + explicit confirmation."""
        if not isinstance(payload, dict):
            raise JobError(400, "INVALID_INPUT", "请求内容需为对象")
        client_id = payload.get("clientRequestId")
        if client_id is not None and (not isinstance(client_id, str) or not CLIENT_ID.fullmatch(client_id)):
            raise JobError(400, "INVALID_INPUT", "clientRequestId 需为 8～64 位字母数字")
        if payload.get("confirmed") is not True:
            raise JobError(400, "CONFIRMATION_REQUIRED",
                           "请先核对保存的代码版本与执行参数并明确确认；确认前不会启动回测")
        confirmation = payload.get("confirmation")
        if not isinstance(confirmation, dict):
            raise JobError(400, "CONFIRMATION_REQUIRED", "缺少确认摘要（sourceVersionId/codeSha256）")
        unknown = sorted(set(confirmation) - WORKBENCH_CONFIRMATION_KEYS)
        if unknown:
            raise JobError(400, "INVALID_INPUT", "确认摘要包含不支持的字段：%s" % "、".join(unknown))
        strategy_id = payload.get("strategyId")
        if not isinstance(strategy_id, str) or not workbench_strategies.STRATEGY_ID.fullmatch(strategy_id):
            raise JobError(400, "INVALID_INPUT", "策略编号格式不正确")
        source_version_id = payload.get("sourceVersionId") or confirmation.get("sourceVersionId")
        if not isinstance(source_version_id, str) or not workbench_strategies.SOURCE_VERSION_ID.fullmatch(
                source_version_id):
            raise JobError(400, "INVALID_INPUT", "源代码版本编号格式不正确")
        confirmed_version = confirmation.get("sourceVersionId")
        if confirmed_version not in (None, "") and confirmed_version != source_version_id:
            raise JobError(409, "CONFIRMATION_MISMATCH",
                           "确认摘要中的源代码版本与请求不一致；请重新核对保存版本后再确认")
        try:
            frozen = self.strategies.get_run_source(strategy_id, source_version_id)
        except workbench_strategies.StrategyError as exc:
            raise JobError(exc.status, exc.code, exc.message) from exc
        if confirmation.get("codeSha256") != frozen["codeSha256"]:
            raise JobError(409, "CONFIRMATION_MISMATCH",
                           "确认摘要中的代码摘要与保存版本不一致；代码已变化，请重新保存并确认")
        try:
            params = normalize_workbench_params(payload.get("params"))
        except backtest_engine.BacktestInputError as exc:
            raise JobError(400, exc.code, exc.message) from exc
        params_digest = workbench_params_digest(params)
        client_digest = confirmation.get("paramsDigest")
        if client_digest not in (None, ""):
            if not isinstance(client_digest, str) or client_digest != params_digest:
                raise JobError(409, "CONFIRMATION_MISMATCH",
                               "执行参数与确认摘要不一致；参数已变化，请重新确认")
        request_digest = backtest_engine.digest({
            "kind": WORKBENCH_KIND, "strategyId": strategy_id,
            "sourceVersionId": source_version_id, "codeSha256": frozen["codeSha256"],
            "params": params,
        })
        directory = None
        with self._lock:
            try:
                index = _read_json(self.root / "index.json", {}) or {}
                if client_id:
                    existing = index.get(client_id)
                    if existing:
                        if existing.get("digest") != request_digest:
                            raise JobError(409, "REQUEST_CONFLICT",
                                           "同一 clientRequestId 已用于不同的策略版本或执行参数；请换一个新的编号")
                        try:
                            job = self.get(existing["jobId"])
                        except JobError:
                            index.pop(client_id, None)
                        else:
                            job["replayed"] = True
                            return job
                job_id = "bt_" + secrets.token_hex(6)
                created = self.now()
                strategy_meta = {
                    "strategyId": strategy_id,
                    "name": frozen["name"],
                    "version": frozen["version"],
                    "sourceVersionId": source_version_id,
                    "codeSha256": frozen["codeSha256"],
                    "createdAt": frozen["createdAt"],
                    "paramsDefaults": frozen.get("paramsDefaults"),
                }
                confirmation_meta = {
                    "sourceVersionId": source_version_id,
                    "codeSha256": frozen["codeSha256"],
                    "paramsDigest": params_digest,
                    "confirmedAt": created,
                    "clientParamsDigest": client_digest or None,
                }
                request = {
                    "schemaVersion": WORKBENCH_SCHEMA_VERSION,
                    "kind": WORKBENCH_KIND,
                    "jobId": job_id,
                    "clientRequestId": client_id or "",
                    "requestDigest": request_digest,
                    "createdAt": created,
                    "strategy": strategy_meta,
                    "confirmation": confirmation_meta,
                    "params": params,
                    "code": params["code"],
                    "start": params["start"],
                    "end": params["end"],
                    "source": {"kind": WORKBENCH_KIND, "strategyId": strategy_id,
                               "strategyVersion": frozen["version"], "strategyName": frozen["name"],
                               "sourceVersionId": source_version_id},
                }
                manifest = {
                    "schemaVersion": WORKBENCH_SCHEMA_VERSION,
                    "kind": WORKBENCH_KIND,
                    "jobId": job_id,
                    "clientRequestId": client_id or "",
                    "requestDigest": request_digest,
                    "state": "queued",
                    "stage": "queued",
                    "createdAt": created,
                    "updatedAt": created,
                    "startedAt": None,
                    "finishedAt": None,
                    "cancelRequestedAt": None,
                    "versions": {
                        "engine": WORKBENCH_ENGINE,
                        "programRunnerSha256": _program_runner_sha256(),
                        "environment": _workbench_environment(),
                        "ledgerSchema": ledger_module.SCHEMA_VERSION,
                        "dataHash": None,
                    },
                    "notebook": None,
                    "data": None,
                    "resultHash": None,
                    "ledgerHash": None,
                    "error": None,
                    "strategy": strategy_meta,
                    "confirmation": confirmation_meta,
                    "availability": pending_workbench_availability(
                        "任务已创建，运行完成后提供账本", bool(params.get("benchmark"))),
                }
                candidate = self.root / job_id
                candidate.mkdir(parents=True, exist_ok=False)
                directory = candidate
                self._write_workbench_source(directory, frozen)
                _write_json(directory / "request.json", request)
                _write_json(directory / "manifest.json", manifest)
                if client_id:
                    index[client_id] = {"jobId": job_id, "digest": request_digest}
                    _write_json(self.root / "index.json", index)
                self._log(directory, "工作台任务已创建（queued）：策略「%s」版本 %s，源代码 hash %s" % (
                    frozen["name"], frozen["version"], frozen["codeSha256"][:12]))
                job = public_job(manifest, request)
                job["replayed"] = False
            except Exception:
                if directory is not None:
                    self._discard_workbench_creation(directory, client_id)
                raise
        try:
            self._start(job_id)
        except Exception:
            with self._lock:
                self._discard_workbench_creation(directory, client_id)
            raise
        return job

    def _discard_workbench_creation(self, directory, client_id):
        """Rollback a failed creation without removing another request's index entry."""
        try:
            index = _read_json(self.root / "index.json", {}) or {}
            if client_id and (index.get(client_id) or {}).get("jobId") == directory.name:
                index.pop(client_id)
                _write_json(self.root / "index.json", index)
        finally:
            (self.root / "index.json.tmp").unlink(missing_ok=True)
            shutil.rmtree(directory)

    def workbench(self, job_id):
        """Bind one run to its frozen code/params/data/environment + availability."""
        directory, manifest, request = self._load(job_id)
        kind = manifest.get("kind") or "fixed"
        job = self.get(job_id)
        if kind != WORKBENCH_KIND:
            return {
                "job": job,
                "kind": "fixed",
                "strategy": None,
                "source": {
                    "available": False,
                    "type": "notebook",
                    "reason": "旧任务由固定 ma_cross_v1 引擎运行，没有保存的策略源代码版本；"
                              "Notebook 是可查看/导出的原产物",
                },
                "confirmation": None,
                "params": request.get("params") or {},
                "availability": legacy_availability(),
                "ledgerSummary": None,
                "data": manifest.get("data"),
                "benchmark": manifest.get("benchmark"),
                "notebook": manifest.get("notebook"),
                "environment": manifest.get("versions"),
                "error": manifest.get("error"),
                "stage": manifest.get("stage") or _stage_for_state(manifest.get("state")),
                "message": "此历史版本未记录逐笔成交/持仓快照/策略决策日志；不返回空账本冒充零成交。",
            }
        workbench_dir = directory / "workbench"
        strategy = manifest.get("strategy") or request.get("strategy") or {}
        source = {
            "available": False,
            "code": None,
            "codeSha256": strategy.get("codeSha256"),
            "sourceVersionId": strategy.get("sourceVersionId"),
            "reason": "冻结源代码文件缺失",
        }
        source_path = workbench_dir / "source.py"
        if source_path.is_file():
            try:
                code = source_path.read_text(encoding="utf-8")
            except OSError:
                code = None
            if code is not None:
                if hashlib.sha256(code.encode("utf-8")).hexdigest() == strategy.get("codeSha256"):
                    source.update({"available": True, "code": code, "reason": ""})
                else:
                    source["reason"] = "冻结源代码摘要与任务记录不一致，拒绝作为本次运行代码展示"
        ledger = None
        if manifest.get("state") == "succeeded":
            ledger = _read_json(workbench_dir / "ledger.json")
        ledger_summary = None
        if isinstance(ledger, dict):
            try:
                ledger_summary = {
                    "fills": len(ledger["fills"]),
                    "roundTrips": len(ledger["completedTrades"]),
                    "finalEquity": ledger["account"]["finalEquity"],
                    "feesTotal": ledger["account"]["fees"]["total"],
                }
            except (KeyError, TypeError):
                ledger_summary = None
        availability = dict(manifest.get("availability") or
                            pending_workbench_availability("运行完成后提供账本"))
        if not source["available"]:
            availability["source"] = False
        return {
            "job": job,
            "kind": WORKBENCH_KIND,
            "strategy": _public_strategy(strategy),
            "source": source,
            "confirmation": manifest.get("confirmation") or request.get("confirmation"),
            "params": request.get("params") or {},
            "availability": availability,
            "ledgerSummary": ledger_summary,
            "data": manifest.get("data"),
            "benchmark": manifest.get("benchmark"),
            "environment": manifest.get("versions"),
            "workbench": manifest.get("workbench"),
            "notebook": manifest.get("notebook"),
            "error": manifest.get("error"),
            "stage": manifest.get("stage") or _stage_for_state(manifest.get("state")),
            "limits": ledger.get("limits") if isinstance(ledger, dict) else None,
        }

    def export_csv(self, job_id, kind):
        """Return ``(filename, bytes)`` for one of the four ledger CSVs."""
        if kind not in ("fills", "equity", "positions", "decisions"):
            raise JobError(400, "INVALID_INPUT",
                           "kind 需为 fills、equity、positions 或 decisions")
        directory, manifest, _request = self._load(job_id)
        if manifest.get("kind") != WORKBENCH_KIND:
            raise JobError(409, "LEDGER_NOT_RECORDED",
                           "此历史版本未记录账本明细，无法导出该类型 CSV；旧任务可用 Notebook 或原有报告")
        if manifest.get("state") != "succeeded":
            raise JobError(409, "JOB_NOT_SUCCEEDED", "任务尚未成功完成，暂无可导出的账本")
        path = directory / "workbench" / (kind + ".csv")
        if not path.is_file():
            raise JobError(409, "LEDGER_NOT_RECORDED", "该任务的 %s CSV 不存在" % kind)
        return "%s_%s.csv" % (job_id, kind), path.read_bytes()

    def _fail_workbench(self, directory, code, message, line=None, column=None, errors=None):
        self._log(directory, "失败：%s %s" % (code, message))
        error = {"code": code, "message": message}
        if line is not None:
            error["line"] = line
        if column is not None:
            error["column"] = column
        if errors:
            error["errors"] = errors
        try:
            manifest = self._manifest(directory)
        except JobError:
            manifest = {}
        if manifest.get("state") in TERMINAL:
            return manifest
        availability = dict(manifest.get("availability") or {})
        availability.update({"message": "任务失败，未发布账本；没有成功结果可查看"})
        return self._update(directory, state="failed", stage="failed", finishedAt=self.now(),
                            error=error, availability=availability)

    def _cancel_workbench(self, directory):
        manifest = self._manifest(directory)
        availability = dict(manifest.get("availability") or {})
        availability.update({"message": "任务已取消，未发布账本"})
        return self._update(directory, state="cancelled", stage="cancelled",
                            finishedAt=self.now(), availability=availability)

    def _run_workbench(self, directory, manifest, request):
        try:
            params = request["params"]
            strategy = request.get("strategy") or {}
            benchmark_meta = None
            benchmark_path = None
            self._update(directory, state="running", stage="fetching", startedAt=self.now())
            if self._cancelled(directory):
                return self._cancel_workbench(directory)
            source_path = directory / "workbench" / "source.py"
            try:
                source = source_path.read_text(encoding="utf-8")
            except OSError:
                return self._fail_workbench(directory, "SOURCE_MISSING", "冻结源代码缺失，拒绝执行")
            if hashlib.sha256(source.encode("utf-8")).hexdigest() != strategy.get("codeSha256"):
                return self._fail_workbench(directory, "SOURCE_HASH_MISMATCH",
                                            "冻结源代码与保存版本的 codeSha256 不一致，拒绝执行")
            self._log(directory, "开始取数：%s %s ~ %s" % (
                params["code"], params["start"], params["end"]))
            try:
                bars = self.fetcher(params["code"], params["start"], params["end"])
            except DataError as exc:
                return self._fail_workbench(directory, exc.code, exc.message)
            except Exception as exc:  # network adapters must not become fake results
                return self._fail_workbench(directory, "DATA_UNAVAILABLE",
                                            "行情读取失败（%s）" % type(exc).__name__)
            if self._cancelled(directory):
                return self._cancel_workbench(directory)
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
            self._log(directory, "快照完成：%d 条，区间内 %d 条，hash %s" % (
                len(bars), len(in_range), snapshot["hash"][:12]))
            if params.get("benchmark"):
                try:
                    option = benchmarks.get(params["benchmark"])
                except benchmarks.BenchmarkError as exc:
                    return self._fail_workbench(directory, exc.code, exc.message)
                self._log(directory, "开始取指数基准：%s %s ~ %s" % (
                    option["name"], params["start"], params["end"]))
                try:
                    index_bars = self.benchmark_fetcher(option["id"], params["start"], params["end"])
                except (DataError, benchmarks.BenchmarkError) as exc:
                    return self._fail_workbench(directory, exc.code, exc.message)
                except Exception as exc:
                    return self._fail_workbench(directory, "DATA_UNAVAILABLE",
                                                "指数基准读取失败（%s）" % type(exc).__name__)
                if self._cancelled(directory):
                    return self._cancel_workbench(directory)
                benchmark_snapshot = benchmarks.snapshot_document(
                    option, index_bars, self.now(), params["start"], params["end"])
                _write_json(directory / "data" / "benchmark.json", benchmark_snapshot)
                benchmark_meta = {key: value for key, value in benchmark_snapshot.items()
                                  if key != "bars"}
                benchmark_path = str(directory / "data" / "benchmark.json")
                self._log(directory, "指数基准快照完成：%d 条，hash %s" % (
                    len(index_bars), benchmark_snapshot["hash"][:12]))
            workbench_dir = directory / "workbench"
            workbench_dir.mkdir(exist_ok=True)
            spec = {
                "schemaVersion": 1,
                "jobId": request["jobId"],
                "engine": WORKBENCH_ENGINE,
                "strategy": {
                    "strategyId": strategy.get("strategyId"),
                    "name": strategy.get("name"),
                    "version": strategy.get("version"),
                    "sourceVersionId": strategy.get("sourceVersionId"),
                    "codeSha256": strategy.get("codeSha256"),
                },
                "params": params,
                "dataPath": str(directory / "data" / "daily.json"),
                "benchmarkPath": benchmark_path,
                "sourcePath": str(source_path),
                "outputPath": str(workbench_dir / "ledger.json"),
                "errorPath": str(workbench_dir / "error.json"),
                "timeoutSeconds": self.workbench_timeout,
                "limits": {
                    "cpuSeconds": self.workbench_timeout + 5,
                    "addressSpaceMb": WORKBENCH_LIMITS["addressSpaceMb"],
                    "fileSizeMb": WORKBENCH_LIMITS["fileSizeMb"],
                    "openFiles": WORKBENCH_LIMITS["openFiles"],
                },
                "input": {
                    "engine": WORKBENCH_ENGINE,
                    "dataHash": snapshot["hash"],
                    "requestDigest": request["requestDigest"],
                    "codeSha256": strategy.get("codeSha256"),
                    "strategyId": strategy.get("strategyId"),
                    "sourceVersionId": strategy.get("sourceVersionId"),
                    "strategyVersion": strategy.get("version"),
                    "paramsDigest": (request.get("confirmation") or {}).get("paramsDigest"),
                },
            }
            if benchmark_meta:
                spec["input"]["benchmarkHash"] = benchmark_meta["hash"]
            _write_json(workbench_dir / "run.json", spec)
            versions = {**manifest.get("versions", {}), "dataHash": snapshot["hash"]}
            if benchmark_meta:
                versions["benchmarkHash"] = benchmark_meta["hash"]
            self._update(directory, stage="running_strategy", data=meta,
                         benchmark=benchmark_meta, versions=versions)
            if self._cancelled(directory):
                return self._cancel_workbench(directory)
            execution_result = managed_execution.run_managed(
                command=[sys.executable, "-I", "-B",
                         str(Path(workbench_runner.__file__)), str(workbench_dir / "run.json")],
                cwd=directory,
                stdout_path=workbench_dir / "runner.out",
                stderr_path=workbench_dir / "runner.err",
                timeout_seconds=self.workbench_timeout,
                cancel_check=lambda: self._cancelled(directory),
                limits={
                    "cpuSeconds": self.workbench_timeout + 5,
                    "addressSpaceMb": WORKBENCH_LIMITS["addressSpaceMb"],
                    "fileSizeMb": WORKBENCH_LIMITS["fileSizeMb"],
                    "openFiles": WORKBENCH_LIMITS["openFiles"],
                },
                env=managed_execution.clean_environment(tmp_dir=workbench_dir),
            )
            self._log(directory, "策略子进程结束：exit=%s signal=%s 耗时 %dms%s%s" % (
                execution_result["exitCode"], execution_result["signal"],
                execution_result["durationMs"],
                "，超时终止" if execution_result["timedOut"] else "",
                "，已取消" if execution_result["cancelled"] else ""))
            if execution_result["cancelled"] or self._cancelled(directory):
                return self._cancel_workbench(directory)
            if execution_result["timedOut"]:
                return self._fail_workbench(
                    directory, "TIMEOUT",
                    "策略执行超过 %d 秒被终止；常见原因是无法结束的循环或过重的计算"
                    % self.workbench_timeout)
            error_payload = _read_json(workbench_dir / "error.json")
            if isinstance(error_payload, dict) and error_payload:
                return self._fail_workbench(
                    directory, error_payload.get("code") or "EXECUTION_FAILED",
                    error_payload.get("message") or "策略执行失败",
                    error_payload.get("line"), error_payload.get("column"),
                    error_payload.get("errors"))
            ledger = _read_json(workbench_dir / "ledger.json")
            if not isinstance(ledger, dict):
                tail = (execution_result.get("stderrTail") or "").strip().splitlines()
                suffix = ("；" + tail[-1][:160]) if tail else ""
                return self._fail_workbench(
                    directory, "EXECUTION_FAILED",
                    "策略子进程没有产出账本（exit=%s%s）%s" % (
                        execution_result["exitCode"],
                        "，signal=%s" % execution_result["signal"]
                        if execution_result["signal"] else "", suffix))
            self._update(directory, stage="writing")
            ledger_input = ledger.get("input") if isinstance(ledger.get("input"), dict) else {}
            problems = []
            if ledger_input.get("dataHash") != snapshot["hash"]:
                problems.append("数据快照")
            if benchmark_meta and ledger_input.get("benchmarkHash") != benchmark_meta.get("hash"):
                problems.append("指数快照")
            if ledger_input.get("requestDigest") != request["requestDigest"]:
                problems.append("请求摘要")
            if ledger_input.get("codeSha256") != strategy.get("codeSha256"):
                problems.append("源代码摘要")
            if backtest_engine.digest(ledger.get("params") or {}) != workbench_params_digest(params):
                problems.append("执行参数")
            if problems:
                return self._fail_workbench(
                    directory, "LEDGER_INPUT_MISMATCH",
                    "账本记录的%s与任务冻结输入不一致，拒绝发布" % "、".join(problems))
            validation = ledger_module.validate(ledger)
            if not validation["ok"]:
                reasons = [item["message"] for item in validation["errors"][:3]]
                return self._fail_workbench(
                    directory, "LEDGER_RECONCILIATION_FAILED",
                    "账本发布前校验未通过：%s" % "；".join(reasons),
                    errors=validation["errors"][:10])
            ledger["reconciliation"] = validation["reconciliation"]
            ledger_hash = validation["ledgerHash"]
            availability = published_workbench_availability(bool(benchmark_meta))
            result = self._build_workbench_result(request, strategy, benchmark_meta, ledger, ledger_hash)
            self._write_workbench_csvs(directory, ledger)
            notebook = build_workbench_notebook(request["jobId"], directory, request, meta,
                                                benchmark_meta, ledger, ledger_hash,
                                                result["resultHash"])
            text = json.dumps(notebook, ensure_ascii=False, indent=1)
            original = directory / "original" / "strategy.ipynb"
            original.parent.mkdir(parents=True, exist_ok=True)
            original.write_text(text, encoding="utf-8")
            working = directory / "strategy.ipynb"
            if not working.exists():
                working.write_text(text, encoding="utf-8")
            _write_json(directory / "result.json", result)
            notebook_meta = {
                "original": "original/strategy.ipynb",
                "working": "strategy.ipynb",
                "originalSha256": _sha256_bytes(original.read_bytes()),
                "workingSha256": _sha256_bytes(working.read_bytes()),
                "expectedResultHash": result["resultHash"],
                "expectedLedgerHash": ledger_hash,
                "export": True,
                "versions": [{"version": "v1", "sha256": _sha256_bytes(original.read_bytes()),
                              "savedAt": self.now(),
                              "note": "工作台运行导出的可复算 Notebook"}],
            }
            final_versions = {**manifest.get("versions", {}), "dataHash": snapshot["hash"],
                              "ledgerHash": ledger_hash,
                              "strategySourceVersionId": strategy.get("sourceVersionId"),
                              "codeSha256": strategy.get("codeSha256")}
            if benchmark_meta:
                final_versions["benchmarkHash"] = benchmark_meta["hash"]
            self._update(
                directory, state="succeeded", stage="published", finishedAt=self.now(),
                versions=final_versions, data=meta, benchmark=benchmark_meta,
                resultHash=result["resultHash"], ledgerHash=ledger_hash,
                availability=availability, strategy=strategy,
                workbench={
                    "source": "workbench/source.py",
                    "input": "workbench/run.json",
                    "ledger": "workbench/ledger.json",
                    "notebook": "original/strategy.ipynb",
                    "runner": {
                        "exitCode": execution_result["exitCode"],
                        "signal": execution_result["signal"],
                        "durationMs": execution_result["durationMs"],
                        "timeoutSeconds": self.workbench_timeout,
                    },
                    "files": ["fills.csv", "equity.csv", "positions.csv", "decisions.csv"],
                },
                notebook=notebook_meta)
            self._log(directory, "工作台任务完成：%d 笔成交，%d 笔往返交易，期末权益 %.2f，账本 hash %s" % (
                len(ledger["fills"]), len(ledger["completedTrades"]),
                ledger["account"]["finalEquity"], ledger_hash[:12]))
        except Exception:
            detail = traceback.format_exc(limit=3)
            try:
                manifest = self._manifest(directory)
                if manifest.get("state") in TERMINAL:
                    return
                self._log(directory, "内部错误：" + detail.strip().splitlines()[-1])
                self._update(directory, state="failed", stage="failed", finishedAt=self.now(),
                             error={"code": "INTERNAL_ERROR",
                                    "message": "工作台回测执行失败；详情见运行日志"})
            except Exception:
                pass

    def _build_workbench_result(self, request, strategy, benchmark_meta, ledger, ledger_hash):
        result = {
            "schemaVersion": WORKBENCH_SCHEMA_VERSION,
            "kind": WORKBENCH_KIND,
            "engine": WORKBENCH_ENGINE,
            "input": dict(ledger.get("input") or {}),
            "strategy": _public_strategy(strategy),
            "params": dict(request["params"]),
            "metrics": ledger["metrics"],
            "account": ledger["account"],
            "availability": published_workbench_availability(bool(benchmark_meta)),
            "ledger": ledger,
            "ledgerHash": ledger_hash,
            "limits": ledger["limits"],
            "notes": [],
        }
        if benchmark_meta:
            equity = ledger.get("equity") or []
            index = {key: benchmark_meta.get(key) for key in (
                "id", "name", "symbol", "type", "adjustment", "source", "sourceUrl",
                "note", "asOf", "retrievedAt", "hash")}
            index.update({
                "firstDate": equity[0]["date"] if equity else None,
                "lastDate": equity[-1]["date"] if equity else None,
                "firstClose": equity[0].get("indexClose") if equity else None,
                "lastClose": equity[-1].get("indexClose") if equity else None,
            })
            result["index"] = index
            result["comparison"] = {
                "start": equity[0]["date"] if equity else None,
                "end": equity[-1]["date"] if equity else None,
                "tradingDays": len(equity),
            }
        result["resultHash"] = backtest_engine.digest(result)
        return result

    def _write_workbench_csvs(self, directory, ledger):
        target = directory / "workbench"
        fill_keys = ("fillId", "decisionDate", "date", "code", "side", "shares", "price",
                     "grossAmount", "commission", "stampDuty", "slippageAmount", "feeTotal",
                     "netCashFlow", "cashAfter", "sharesAfter", "reason", "decisionId",
                     "timePrecision")
        self._write_csv(target / "fills.csv", fill_keys,
                        [[_csv_value(fill.get(key)) for key in fill_keys]
                         for fill in ledger.get("fills") or []])
        has_index = any("indexEquity" in point for point in ledger.get("equity") or [])
        equity_header = ["date", "cash", "positionValue", "equity", "drawdown",
                         "benchmarkEquity", "benchmarkClose"]
        if has_index:
            equity_header += ["indexEquity", "indexClose"]
        self._write_csv(target / "equity.csv", tuple(equity_header),
                        [[_csv_value(point.get(key)) for key in equity_header]
                         for point in ledger.get("equity") or []])
        position_keys = ledger_module.POSITION_KEYS
        self._write_csv(target / "positions.csv", position_keys,
                        [[_csv_value(position.get(key)) for key in position_keys]
                         for position in ledger.get("positions") or []])
        decision_keys = ("decisionId", "date", "decisionDate", "code", "signal", "action",
                         "reason", "level", "fillId", "detail")
        rows = []
        for event in ledger.get("decisions") or []:
            row = []
            for key in decision_keys:
                value = event.get(key)
                if key == "detail" and value is not None:
                    value = json.dumps(value, ensure_ascii=False, sort_keys=True)
                row.append(_csv_value(value))
            rows.append(row)
        self._write_csv(target / "decisions.csv", decision_keys, rows)


def normalize_workbench_params(raw):
    """Validate the closed execution-parameter schema for kind="workbench" jobs."""
    if not isinstance(raw, dict):
        raise backtest_engine.BacktestInputError("INVALID_INPUT", "缺少回测参数")
    unknown = sorted(set(raw) - WORKBENCH_PARAM_KEYS)
    if unknown:
        raise backtest_engine.BacktestInputError(
            "UNSUPPORTED_FIELD",
            "不支持的执行参数字段：%s。工作台执行参数为 %s（策略参数在源代码的 STRATEGY_PARAMS 中）"
            % ("、".join(unknown), "、".join(sorted(WORKBENCH_PARAM_KEYS))))
    code = str(raw.get("code") or "").strip()
    if len(code) != 6 or not code.isdigit():
        raise backtest_engine.BacktestInputError("INVALID_INPUT", "请输入六位 A 股代码")
    start = backtest_engine._date(raw.get("start"), "开始日期")
    end = backtest_engine._date(raw.get("end"), "结束日期")
    if start >= end:
        raise backtest_engine.BacktestInputError("INVALID_INPUT", "结束日期必须晚于开始日期")
    params = {
        "code": code,
        "start": start,
        "end": end,
        "capital": backtest_engine._number(
            raw.get("capital", WORKBENCH_DEFAULT_EXECUTION["capital"]), "初始资金", 1000, 100000000),
        "commissionBps": backtest_engine._number(
            raw.get("commissionBps", WORKBENCH_DEFAULT_EXECUTION["commissionBps"]), "佣金", 0, 100),
        "stampDutyBps": backtest_engine._number(
            raw.get("stampDutyBps", WORKBENCH_DEFAULT_EXECUTION["stampDutyBps"]), "印花税", 0, 100),
        "slippageBps": backtest_engine._number(
            raw.get("slippageBps", WORKBENCH_DEFAULT_EXECUTION["slippageBps"]), "滑点", 0, 100),
    }
    benchmark_id = raw.get("benchmark")
    if benchmark_id not in (None, ""):
        try:
            params["benchmark"] = benchmarks.get(benchmark_id)["id"]
        except benchmarks.BenchmarkError as exc:
            raise backtest_engine.BacktestInputError(exc.code, exc.message) from exc
    return params


def workbench_params_digest(params):
    return backtest_engine.digest(params)


def _program_runner_sha256():
    try:
        return _sha256_bytes(Path(workbench_runner.__file__).read_bytes())
    except OSError:
        return ""


def _workbench_environment():
    return "python-%s-subprocess-v1" % sys.version.split()[0]


def _csv_value(value):
    if value is None:
        return ""
    if isinstance(value, float):
        return repr(round(value, 6))
    return value


def build_workbench_notebook(job_id, directory, request, data_meta, benchmark_meta, ledger,
                             ledger_hash, result_hash=None):
    """Export a Notebook that re-runs the same frozen source/data through the same ledger engine."""
    strategy = request.get("strategy") or {}
    params = request.get("params") or {}
    strategy_lines = (
        "- 策略：`{name}`（保存版本 {version}，sourceVersionId `{sid}`）\n"
        "- 源代码 codeSha256：`{sha}`　Workbench 运行引擎：`{engine}`\n"
        "- 执行参数：标的 `{code}`，区间 `{start} ~ {end}`，初始资金 {capital:,.0f} 元，"
        "佣金 {commission}bp（每边最低 5 元）、印花税 {stamp}bp（仅卖出）、滑点 {slip}bp\n"
        "- 数据：{source}　前复权　截止 {as_of}　抓取 {retrieved}　快照 hash `{data_hash}`"
    ).format(
        name=strategy.get("name"), version=strategy.get("version"),
        sid=strategy.get("sourceVersionId"), sha=strategy.get("codeSha256"),
        engine=WORKBENCH_ENGINE, code=params.get("code"), start=params.get("start"),
        end=params.get("end"), capital=float(params.get("capital") or 0),
        commission=params.get("commissionBps"), stamp=params.get("stampDutyBps"),
        slip=params.get("slippageBps"), source=data_meta.get("source"),
        as_of=data_meta.get("asOf"), retrieved=data_meta.get("retrievedAt"),
        data_hash=data_meta.get("hash"))
    if benchmark_meta:
        strategy_lines += (
            "\n- 指数基准：{name}（{adjustment}），来源 {source}，截止 {as_of}，"
            "快照 hash `{hash}`".format(
                name=benchmark_meta.get("name"), adjustment=benchmark_meta.get("adjustment"),
                source=benchmark_meta.get("source"), as_of=benchmark_meta.get("asOf"),
                hash=benchmark_meta.get("hash")))
    intro = """# 回测工作台 Notebook · {job}

{strategy_lines}

- 账本 hash（发布时）：`{ledger_hash}`
- 期末权益：{final_equity:,.2f} 元　成交笔数：{fill_count}　往返交易：{round_trips}

本 Notebook 是**导出/高级研究格式**，不是工作台执行权威。它读取本任务冻结的
`workbench/source.py`、`data/daily.json`（以及可选的指数快照），调用与后端**相同**的
`backend/backtest/program_runner.py` 账本引擎重算；运行后会校验账本 hash。

在这里修改代码只影响本次临时运行，不会改动工作台已保存的策略版本或已发布结果。
工作台正式运行只执行保存并通过确认的不可变源代码版本。""".format(
        job=job_id, strategy_lines=strategy_lines, ledger_hash=ledger_hash,
        final_equity=float((ledger.get("account") or {}).get("finalEquity") or 0),
        fill_count=len(ledger.get("fills") or []),
        round_trips=len(ledger.get("completedTrades") or []))

    setup = '''import json, sys
from pathlib import Path

JOB_ID = "__JOB_ID__"
EXPECTED_LEDGER_HASH = "__LEDGER_HASH__"
JOB_DIR = Path.cwd()
if not (JOB_DIR / "workbench" / "run.json").is_file():
    JOB_DIR = Path(r"__JOB_DIR__")


def find_repo(start):
    for path in [start, *start.parents]:
        if (path / "backend" / "backtest" / "program_runner.py").is_file():
            return path
    return None


REPO = find_repo(JOB_DIR) or Path(r"__REPO_DIR__")
if not (REPO / "backend" / "backtest" / "program_runner.py").is_file():
    raise SystemExit("找不到 TradingAssistant 仓库；请从项目目录启动本 Notebook")
sys.path.insert(0, str(REPO))
from backend.backtest import program_runner  # noqa: E402

spec = json.loads((JOB_DIR / "workbench" / "run.json").read_text(encoding="utf-8"))
spec["outputPath"] = str(JOB_DIR / "workbench" / "notebook_ledger.json")
spec["errorPath"] = str(JOB_DIR / "workbench" / "notebook_error.json")
result = program_runner.execute_spec(spec)
if not result["ok"]:
    error = result["error"]
    raise AssertionError("策略运行失败：%s %s" % (error.get("code"), error.get("message")))
ledger = result["ledger"]
print("job:", JOB_ID)
for key in ("totalReturn", "annualizedReturn", "maxDrawdown", "benchmarkReturn",
            "fillCount", "roundTripCount", "feesTotal", "finalEquity"):
    print(key, "=", ledger["metrics"].get(key))
'''

    verify = '''import datetime
from backend.backtest import ledger as ledger_module

actual = ledger_module.ledger_hash(ledger)
matches = actual == EXPECTED_LEDGER_HASH
ran_at = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
payload = {
    "jobId": JOB_ID, "ledgerHash": actual, "matches": matches,
    "dataHash": (ledger.get("input") or {}).get("dataHash"),
    "ranAt": ran_at, "fillCount": len(ledger["fills"]),
    "roundTripCount": len(ledger["completedTrades"]),
}
(JOB_DIR / "notebook_run.json").write_text(
    json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
print("expected:", EXPECTED_LEDGER_HASH)
print("actual:  ", actual)
if not matches:
    raise AssertionError(
        "Notebook 重算的账本 hash 与后端发布结果不一致；本次结果不会写回工作台。"
        "若你修改过代码或数据，这是预期行为。")
print("账本 hash 一致：同一冻结代码/数据/参数可复算")
'''

    chart = '''from IPython.display import SVG, display

values = [point["equity"] for point in ledger["equity"]]
bench = [point["benchmarkEquity"] for point in ledger["equity"]]
index = [point.get("indexEquity") for point in ledger["equity"]]
series = [("策略权益（元）", values, "#2675d9", "2"), ("同标的买入持有（元）", bench, "#9aa4b2", "1.5")]
if index and all(value is not None for value in index):
    series.append(("指数基准（元）", index, "#e0a23b", "1.5"))
all_values = [value for _name, values_, _color, _width in series for value in values_]
low, high = min(all_values), max(all_values)
span = max(high - low, 1e-9)


def points(data):
    return " ".join(
        "{:.1f},{:.1f}".format(20 + position * 760 / max(1, len(data) - 1),
                               220 - (value - low) / span * 180)
        for position, value in enumerate(data))


text = " / ".join(name for name, _values, _color, _width in series)
lines = "".join(
    '<polyline points="' + points(values_) + '" fill="none" stroke="' + color
    + '" stroke-width="' + width + '"/>'
    for _name, values_, color, width in series)
display(SVG(
    '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="250">'
    '<text x="20" y="18" font-size="12">' + text + '</text>' + lines + '</svg>'))
'''

    fills = '''if ledger["fills"]:
    print("{:<12}{:<6}{:<8}{:>10}{:>10}{:>12}{:>14}".format(
        "成交日", "方向", "代码", "股数", "成交价", "费用", "成交后现金"))
    for fill in ledger["fills"]:
        print("{:<12}{:<6}{:<8}{:>10}{:>10.4f}{:>12.2f}{:>14.2f}".format(
            fill["date"], fill["side"], fill["code"], fill["shares"],
            fill["price"], fill["feeTotal"], fill["cashAfter"]))
else:
    print("区间内没有成交（零成交已如实记录，不是缺少账本）")
if ledger["completedTrades"]:
    print("\\n已完成往返交易：")
    for trade in ledger["completedTrades"]:
        print("{:<12}{:<12}{:<12}{:>8}{:>12.2f}".format(
            trade["entryDate"], trade["exitDate"], "%.4f" % trade["entryPrice"],
            trade["shares"], trade["pnl"]))
else:
    print("区间内没有完成一笔往返交易")
position = ledger["positions"][-1]
print("\\n期末：持仓 %d 股；现金 %.2f 元；权益 %.2f 元" % (
    position["shares"], position["cash"], position["equity"]))
'''

    notebook = {
        "nbformat": 4,
        "nbformat_minor": 5,
        "metadata": {
            "kernelspec": {"display_name": "Python 3 (ipykernel)", "language": "python",
                           "name": "python3"},
            "language_info": {"name": "python"},
            "tradingassistant": {
                "jobId": job_id, "kind": WORKBENCH_KIND, "engine": WORKBENCH_ENGINE,
                "schemaVersion": WORKBENCH_SCHEMA_VERSION,
                "requestDigest": request.get("requestDigest"),
                "dataHash": data_meta.get("hash"),
                "expectedLedgerHash": ledger_hash,
                "expectedResultHash": result_hash,
                "strategy": {
                    "strategyId": strategy.get("strategyId"),
                    "version": strategy.get("version"),
                    "sourceVersionId": strategy.get("sourceVersionId"),
                    "codeSha256": strategy.get("codeSha256"),
                },
                "demo": False,
                "benchmark": ({"id": benchmark_meta["id"], "hash": benchmark_meta["hash"]}
                              if benchmark_meta else None),
            },
        },
        "cells": [
            _cell("markdown", intro),
            _cell("code", setup.replace("__JOB_ID__", job_id)
                  .replace("__LEDGER_HASH__", ledger_hash)
                  .replace("__JOB_DIR__", str(directory))
                  .replace("__REPO_DIR__", str(ROOT))),
            _cell("code", verify),
            _cell("code", chart),
            _cell("code", fills),
        ],
    }
    return notebook
