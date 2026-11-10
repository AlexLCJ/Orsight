"""Workbench backend: immutable strategy versions, controlled runs, ledger API, legacy compat."""

import datetime as dt
import json
import math
import subprocess
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend import server
from backend.backtest import engine
from backend.backtest import jobs as backtest_jobs
from backend.backtest import strategy_store

DATES = ["2024-01-02", "2024-01-03", "2024-01-04", "2024-01-05", "2024-01-08", "2024-01-09"]
BARS = [
    {"date": "2024-01-02", "open": 10.0, "close": 10.0, "high": 10.1, "low": 9.9, "volume": 10000.0},
    {"date": "2024-01-03", "open": 10.0, "close": 11.0, "high": 11.1, "low": 9.9, "volume": 10000.0},
    {"date": "2024-01-04", "open": 12.0, "close": 12.5, "high": 12.6, "low": 11.9, "volume": 10000.0},
    {"date": "2024-01-05", "open": 12.4, "close": 11.0, "high": 12.5, "low": 10.9, "volume": 10000.0},
    {"date": "2024-01-08", "open": 10.0, "close": 10.5, "high": 10.6, "low": 9.9, "volume": 10000.0},
    {"date": "2024-01-09", "open": 10.7, "close": 11.2, "high": 11.3, "low": 10.6, "volume": 10000.0},
]
BENCHMARK_BARS = [{"date": bar["date"], "close": 1000.0 + index * 10.0}
                  for index, bar in enumerate(BARS)]

CODE_A = '''STRATEGY_PARAMS = {"buyLevel": 10.5, "sellLevel": 11.5}


def on_bar(ctx):
    if ctx.position.shares == 0 and ctx.close > ctx.params["buyLevel"]:
        ctx.order_buy(reason="收盘价站上买入阈值")
    elif ctx.position.shares > 0 and ctx.close < ctx.params["sellLevel"]:
        ctx.order_sell(reason="收盘价跌破卖出阈值")
'''

CODE_B = '''STRATEGY_PARAMS = {"level": 11.9}


def on_bar(ctx):
    if ctx.position.shares == 0 and ctx.close > ctx.params["level"]:
        ctx.order_buy(reason="更高阈值买入")
    elif ctx.position.shares > 0 and ctx.close < 10.2:
        ctx.order_sell(reason="更低阈值卖出")
'''

CODE_LOG_ONLY = 'def on_bar(ctx):\n    ctx.log("只观察，不交易")\n'
CODE_OPEN_POSITION = ('def on_bar(ctx):\n'
                      '    if ctx.bar_index == 4 and ctx.position.shares == 0:\n'
                      '        ctx.order_buy(reason="区间后段建仓")\n')

PARAMS = {
    "code": "600519", "start": DATES[0], "end": DATES[-1], "capital": 100000,
    "commissionBps": 10, "stampDutyBps": 10, "slippageBps": 0,
}
LEGACY_REQUEST = {"clientRequestId": "legacy-workbench-compat-1", "code": "600519",
                  "start": "2024-01-02", "end": DATES[-1], "fast": 3, "slow": 4,
                  "capital": 200000, "commissionBps": 3, "stampDutyBps": 5,
                  "slippageBps": 2}


def sync_store(root, fetcher=None, benchmark_fetcher=None, timeout=60):
    return backtest_jobs.Store(
        root,
        fetcher=fetcher or (lambda code, start, end: [dict(bar) for bar in BARS]),
        runner=lambda job_id: None,
        benchmark_fetcher=benchmark_fetcher or (
            lambda benchmark_id, start, end: [dict(bar) for bar in BENCHMARK_BARS]),
        workbench_timeout=timeout)


def make_strategy(strategies, code=CODE_A, name="工作台测试策略"):
    return strategies.create({"name": name, "description": "单元测试策略",
                              "code": code, "note": "初始版本"})


def create_run(store, strategy, version=None, client_id="workbench-test-0001", params=None,
               confirmation=None):
    version = version or strategy["versions"][-1]
    body = {
        "clientRequestId": client_id,
        "strategyId": strategy["strategyId"],
        "sourceVersionId": version["sourceVersionId"],
        "confirmed": True,
        "confirmation": {"sourceVersionId": version["sourceVersionId"],
                         "codeSha256": version["codeSha256"]},
        "params": dict(PARAMS, **(params or {})),
    }
    if confirmation is not None:
        body["confirmation"].update(confirmation)
    return store.create_workbench(body)


def run_job(store, job_id):
    store._run(job_id)
    return store.get(job_id)


class ValidationTests(unittest.TestCase):
    def test_default_template_passes_validation(self):
        result = strategy_store.validate_source(strategy_store.DEFAULT_TEMPLATE)
        self.assertTrue(result["ok"], result["errors"])
        self.assertTrue(result["interface"]["on_bar"])
        self.assertEqual(result["imports"], [])
        self.assertEqual(result["paramsDefaults"], {"fast": 5, "slow": 20})
        self.assertTrue(result["paramsDefaultsParseable"])
        self.assertIn("on_bar(ctx)", strategy_store.DEFAULT_TEMPLATE)

    def test_syntax_error_reports_line_and_column(self):
        result = strategy_store.validate_source("def on_bar(ctx):\n    return (\n")
        self.assertFalse(result["ok"])
        self.assertEqual(result["errors"][0]["code"], "SYNTAX_ERROR")
        self.assertGreaterEqual(result["errors"][0]["line"], 2)
        self.assertGreaterEqual(result["errors"][0]["column"], 1)

    def test_missing_or_wrong_on_bar_is_rejected(self):
        missing = strategy_store.validate_source("x = 1\n")
        self.assertFalse(missing["ok"])
        self.assertEqual(missing["errors"][-1]["code"], "INVALID_STRATEGY_INTERFACE")
        wrong = strategy_store.validate_source("def on_bar():\n    return None\n")
        self.assertFalse(wrong["ok"])
        self.assertEqual(wrong["errors"][0]["code"], "INVALID_STRATEGY_INTERFACE")

    def test_banned_imports_calls_and_dunder_access_are_rejected(self):
        imported = strategy_store.validate_source(
            "import os\n\ndef on_bar(ctx):\n    return None\n")
        self.assertFalse(imported["ok"])
        self.assertIn("BANNED_IMPORT", [item["code"] for item in imported["errors"]])
        self.assertIn("os", imported["imports"])
        opened = strategy_store.validate_source(
            "def on_bar(ctx):\n    open('/tmp/x', 'w')\n")
        self.assertFalse(opened["ok"])
        self.assertIn("BANNED", " ".join(item["code"] for item in opened["errors"]))
        dunder = strategy_store.validate_source(
            "def on_bar(ctx):\n    return (1).__class__\n")
        self.assertFalse(dunder["ok"])
        self.assertIn("DUNDER_ATTRIBUTE", [item["code"] for item in dunder["errors"]])

    def test_whitelisted_import_is_allowed(self):
        result = strategy_store.validate_source(
            "import math\nfrom statistics import mean\n\n"
            "def on_bar(ctx):\n    return math.sqrt(4) + mean([1, 2])\n")
        self.assertTrue(result["ok"], result["errors"])
        self.assertEqual(result["imports"], ["math", "statistics"])

    def test_oversized_source_is_rejected(self):
        result = strategy_store.validate_source(
            "def on_bar(ctx):\n    return None\n# " + "x" * strategy_store.MAX_SOURCE_BYTES)
        self.assertFalse(result["ok"])
        self.assertEqual(result["errors"][0]["code"], "SOURCE_TOO_LARGE")

    def test_non_literal_params_warns_instead_of_guessing(self):
        result = strategy_store.validate_source(
            "STRATEGY_PARAMS = dict(fast=2)\n\ndef on_bar(ctx):\n    return None\n")
        self.assertTrue(result["ok"])
        self.assertIsNone(result["paramsDefaults"])
        self.assertEqual(result["warnings"][0]["code"], "PARAMS_NOT_STATIC")


class StrategyStoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = strategy_store.StrategyStore(Path(self.tmp.name) / "strategies")

    def test_default_strategy_is_created_once_from_the_template(self):
        first = self.store.ensure_default()
        second = self.store.ensure_default()
        self.assertEqual(first["strategyId"], second["strategyId"])
        self.assertEqual(first["versionCount"], 1)
        version = first["versions"][0]
        self.assertIn("STRATEGY_PARAMS", version["code"])
        self.assertEqual(version["paramsDefaults"], {"fast": 5, "slow": 20})
        self.assertTrue(strategy_store.SOURCE_VERSION_ID.fullmatch(version["sourceVersionId"]))
        self.assertEqual(version["version"], 1)

    def test_versions_are_append_only_and_immutable(self):
        strategy = make_strategy(self.store)
        strategy_id = strategy["strategyId"]
        first = strategy["versions"][0]
        added = self.store.add_version(strategy_id, {"code": CODE_B, "note": "第二版"})
        self.assertFalse(added["reused"])
        detail = self.store.get(strategy_id)
        self.assertEqual([version["version"] for version in detail["versions"]], [1, 2])
        self.assertEqual(detail["versions"][0]["code"], CODE_A,
                         "adding a version must not rewrite the earlier source")
        self.assertEqual(detail["versions"][0]["codeSha256"], first["codeSha256"])
        self.assertNotEqual(detail["versions"][0]["sourceVersionId"],
                            detail["versions"][1]["sourceVersionId"])
        self.assertEqual(self.store.get_version(strategy_id, first["sourceVersionId"])["code"],
                         CODE_A)

    def test_saving_identical_source_reuses_the_same_immutable_version(self):
        strategy = make_strategy(self.store)
        again = self.store.add_version(strategy["strategyId"], {"code": CODE_A, "note": "重复保存"})
        self.assertTrue(again["reused"])
        self.assertEqual(again["version"]["version"], 1)
        detail = self.store.get(strategy["strategyId"])
        self.assertEqual(len(detail["versions"]), 1)

    def test_list_summaries_omit_full_source_but_detail_includes_it(self):
        make_strategy(self.store)
        items = self.store.list()
        self.assertEqual(len(items), 1)
        self.assertNotIn("code", items[0]["versions"][0])
        detail = self.store.get(items[0]["strategyId"])
        self.assertIn("code", detail["versions"][0])

    def test_invalid_source_is_rejected_with_locations(self):
        with self.assertRaises(strategy_store.StrategyError) as caught:
            self.store.create({"name": "坏策略", "code": "def on_bar(ctx:\n"})
        self.assertEqual(caught.exception.status, 400)
        self.assertEqual(caught.exception.code, "INVALID_STRATEGY_SOURCE")
        self.assertTrue(caught.exception.errors)
        self.assertIn("line", caught.exception.errors[0])

    def test_unknown_strategy_and_version_are_404(self):
        with self.assertRaises(strategy_store.StrategyError) as caught:
            self.store.get("st_000000000000")
        self.assertEqual(caught.exception.code, "STRATEGY_NOT_FOUND")
        strategy = make_strategy(self.store)
        with self.assertRaises(strategy_store.StrategyError) as caught:
            self.store.get_version(strategy["strategyId"], "sv_000000000000")
        self.assertEqual(caught.exception.code, "SOURCE_VERSION_NOT_FOUND")


class WorkbenchJobStoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / "backtests"
        self.store = sync_store(self.root)

    def create_and_run(self, strategy, **kwargs):
        job = create_run(self.store, strategy, **kwargs)
        return run_job(self.store, job["jobId"])

    def test_concurrent_requests_replay_one_job_and_preserve_distinct_request_ids(self):
        strategy = make_strategy(self.store.strategies)
        original_read = backtest_jobs._read_json
        for client_ids in (("concurrent-same-01", "concurrent-same-01"),
                           ("concurrent-distinct-01", "concurrent-distinct-02")):
            with self.subTest(client_ids=client_ids):
                barrier = threading.Barrier(2)
                def read(path, default=None):
                    result = original_read(path, default)
                    if path == self.root / "index.json":
                        try:
                            barrier.wait(timeout=0.2)
                        except threading.BrokenBarrierError:
                            pass  # Correct serialization allows only the first reader in.
                    return result
                def create(client_id):
                    try:
                        return create_run(self.store, strategy, client_id=client_id)
                    except Exception as error:
                        return error
                with patch.object(backtest_jobs, "_read_json", side_effect=read), ThreadPoolExecutor(2) as pool:
                    results = list(pool.map(create, client_ids))
                self.assertTrue(all(isinstance(job, dict) for job in results), results)
                if client_ids[0] == client_ids[1]:
                    self.assertEqual(results[0]["jobId"], results[1]["jobId"])
                    self.assertEqual(sorted(job["replayed"] for job in results), [False, True])
                index = original_read(self.root / "index.json")
                for client_id, job in zip(client_ids, results):
                    self.assertEqual(index[client_id]["jobId"], job["jobId"])

    def test_create_failure_removes_partial_job_and_idempotency_entry(self):
        strategy = make_strategy(self.store.strategies)
        original_write = backtest_jobs._write_json
        for stage in ("index", "start"):
            with self.subTest(stage=stage):
                def write(path, payload):
                    if stage == "index" and path == self.root / "index.json":
                        path.with_name("index.json.tmp").write_text("partial write")
                        raise OSError("simulated full disk before index replacement")
                    return original_write(path, payload)
                def start(job_id):
                    raise RuntimeError("simulated thread start failure")
                with patch.object(backtest_jobs, "_write_json", side_effect=write), \
                        patch.object(self.store, "_start", side_effect=start):
                    with self.assertRaises((OSError, RuntimeError)):
                        create_run(self.store, strategy, client_id="failed-create-" + stage)
                self.assertEqual(list(self.root.glob("bt_*")), [])
                index = backtest_jobs._read_json(self.root / "index.json", {})
                self.assertNotIn("failed-create-" + stage, index)
                self.assertFalse((self.root / "index.json.tmp").exists())

    def test_successful_run_publishes_result_ledger_and_artifacts(self):
        strategy = make_strategy(self.store.strategies)
        version = strategy["versions"][0]
        job = create_run(self.store, strategy)
        self.assertEqual(job["kind"], "workbench")
        self.assertEqual(job["stage"], "queued")
        self.assertFalse(job["availability"]["ledger"])
        done = run_job(self.store, job["jobId"])
        self.assertEqual(done["state"], "succeeded")
        self.assertEqual(done["stage"], "published")
        self.assertEqual(done["kind"], "workbench")
        self.assertEqual(done["strategy"]["name"], "工作台测试策略")
        self.assertEqual(done["strategy"]["version"], 1)
        self.assertEqual(done["strategy"]["sourceVersionId"], version["sourceVersionId"])
        self.assertTrue(done["availability"]["ledger"])
        self.assertTrue(done["availability"]["fills"])
        self.assertIsNotNone(done["summary"])
        self.assertAlmostEqual(done["summary"]["finalEquity"], 83134.4)

        directory = self.store.job_dir(job["jobId"])
        for name in ("request.json", "manifest.json", "result.json", "run.log",
                     "strategy.ipynb", "original/strategy.ipynb",
                     "data/daily.json", "data/snapshot.json",
                     "workbench/source.py", "workbench/run.json", "workbench/ledger.json",
                     "workbench/fills.csv", "workbench/equity.csv",
                     "workbench/positions.csv", "workbench/decisions.csv"):
            self.assertTrue((directory / name).is_file(), name)
        manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["ledgerHash"], manifest["versions"]["ledgerHash"])
        self.assertEqual(manifest["confirmation"]["paramsDigest"],
                         backtest_jobs.workbench_params_digest(
                             backtest_jobs.normalize_workbench_params(PARAMS)))

        _job, result = self.store.result(job["jobId"])
        self.assertEqual(result["kind"], "workbench")
        self.assertEqual(result["engine"], "workbench_v1")
        ledger = result["ledger"]
        self.assertTrue(ledger["reconciliation"]["ok"])
        self.assertEqual([fill["side"] for fill in ledger["fills"]], ["buy", "sell"])
        self.assertEqual(len(ledger["completedTrades"]), 1)
        self.assertEqual(ledger["metrics"]["fillCount"], 2)
        self.assertEqual(ledger["availability"]["fills"], True)
        self.assertAlmostEqual(result["resultHash"],
                               engine.digest({key: value for key, value in result.items()
                                              if key != "resultHash"}))

        info = self.store.workbench(job["jobId"])
        for key in ("job", "strategy", "source", "confirmation", "params",
                    "availability", "ledgerSummary"):
            self.assertIn(key, info)
        self.assertEqual(info["strategy"]["name"], "工作台测试策略")
        self.assertEqual(info["strategy"]["version"], 1)
        self.assertTrue(info["source"]["available"])
        self.assertEqual(info["source"]["code"], CODE_A)
        self.assertEqual(info["source"]["sourceVersionId"], version["sourceVersionId"])
        self.assertTrue(info["confirmation"]["paramsDigest"])
        self.assertEqual(info["params"]["capital"], 100000)
        self.assertTrue(info["availability"]["ledger"])
        self.assertTrue(info["availability"]["notebookExport"])
        self.assertTrue(info["availability"]["exportCsv"])
        self.assertEqual(info["ledgerSummary"]["fills"], 2)
        self.assertEqual(info["ledgerSummary"]["roundTrips"], 1)
        self.assertAlmostEqual(info["ledgerSummary"]["finalEquity"], 83134.4)
        self.assertAlmostEqual(info["ledgerSummary"]["feesTotal"], 265.6)

    def test_trade_chart_uses_frozen_bars_and_rejects_changed_snapshot(self):
        strategy = make_strategy(self.store.strategies)
        job = create_run(self.store, strategy)
        run_job(self.store, job["jobId"])
        market = self.store.market_snapshot(job["jobId"])
        self.assertEqual(market["bars"], BARS)
        self.assertEqual(market["code"], PARAMS["code"])
        self.assertEqual(market["adjustment"], "qfq")
        snapshot_path = self.store.job_dir(job["jobId"]) / "data" / "daily.json"
        snapshot = json.loads(snapshot_path.read_text())
        snapshot["bars"][0]["close"] = 999.0
        snapshot_path.write_text(json.dumps(snapshot))
        with self.assertRaises(backtest_jobs.JobError) as caught:
            self.store.market_snapshot(job["jobId"])
        self.assertEqual(caught.exception.code, "SNAPSHOT_HASH_MISMATCH")

    def test_ledger_csv_exports_have_real_rows(self):
        strategy = make_strategy(self.store.strategies)
        done = self.create_and_run(strategy)
        job_id = done["jobId"]
        fills_name, fills = self.store.export_csv(job_id, "fills")
        self.assertTrue(fills_name.startswith(job_id))
        self.assertTrue(fills_name.endswith("_fills.csv"))
        lines = fills.decode("utf-8").splitlines()
        self.assertEqual(lines[0].split(",")[0:4], ["fillId", "decisionDate", "date", "code"])
        self.assertEqual(len(lines), 3)
        self.assertIn("fl_000001", fills.decode("utf-8"))
        equity_header = self.store.export_csv(job_id, "equity")[1].decode("utf-8").splitlines()[0]
        self.assertIn("drawdown", equity_header)
        self.assertIn("benchmarkEquity", equity_header)
        positions = self.store.export_csv(job_id, "positions")[1].decode("utf-8")
        self.assertIn("avgCost", positions)
        decisions = self.store.export_csv(job_id, "decisions")[1].decode("utf-8")
        self.assertIn("order_buy", decisions)
        with self.assertRaises(backtest_jobs.JobError) as caught:
            self.store.export_csv(job_id, "summary")
        self.assertEqual(caught.exception.status, 400)

    def test_confirmation_and_parameter_validation_fail_closed(self):
        strategy = make_strategy(self.store.strategies)
        version = strategy["versions"][0]
        with self.assertRaises(backtest_jobs.JobError) as caught:
            self.store.create_workbench({
                "clientRequestId": "no-confirm-0001", "strategyId": strategy["strategyId"],
                "sourceVersionId": version["sourceVersionId"], "confirmed": False,
                "confirmation": {"sourceVersionId": version["sourceVersionId"],
                                 "codeSha256": version["codeSha256"]},
                "params": dict(PARAMS)})
        self.assertEqual(caught.exception.code, "CONFIRMATION_REQUIRED")
        with self.assertRaises(backtest_jobs.JobError) as caught:
            create_run(self.store, strategy, client_id="bad-sha-0001",
                       confirmation={"codeSha256": "0" * 64})
        self.assertEqual(caught.exception.status, 409)
        self.assertEqual(caught.exception.code, "CONFIRMATION_MISMATCH")
        with self.assertRaises(backtest_jobs.JobError) as caught:
            create_run(self.store, strategy, client_id="bad-digest-0001",
                       confirmation={"paramsDigest": "0" * 64})
        self.assertEqual(caught.exception.code, "CONFIRMATION_MISMATCH")
        expected_digest = backtest_jobs.workbench_params_digest(
            backtest_jobs.normalize_workbench_params(PARAMS))
        accepted = create_run(self.store, strategy, client_id="good-digest-0001",
                              confirmation={"paramsDigest": expected_digest})
        self.assertIsNotNone(accepted["jobId"])
        with self.assertRaises(backtest_jobs.JobError) as caught:
            self.store.create_workbench({
                "clientRequestId": "missing-strategy-01", "strategyId": "st_000000000000",
                "sourceVersionId": version["sourceVersionId"], "confirmed": True,
                "confirmation": {"sourceVersionId": version["sourceVersionId"],
                                 "codeSha256": version["codeSha256"]},
                "params": dict(PARAMS)})
        self.assertEqual(caught.exception.status, 404)
        self.assertEqual(caught.exception.code, "STRATEGY_NOT_FOUND")
        with self.assertRaises(backtest_jobs.JobError) as caught:
            create_run(self.store, strategy, client_id="bad-params-0001",
                       params={"fast": 5})
        self.assertEqual(caught.exception.status, 400)
        self.assertEqual(caught.exception.code, "UNSUPPORTED_FIELD")
        with self.assertRaises(backtest_jobs.JobError) as caught:
            create_run(self.store, strategy, client_id="bad-benchmark-01",
                       params={"benchmark": "sp500"})
        self.assertEqual(caught.exception.code, "UNSUPPORTED_BENCHMARK")

    def test_same_client_request_is_idempotent_and_changes_conflict(self):
        strategy = make_strategy(self.store.strategies)
        first = create_run(self.store, strategy, client_id="idempotent-run-001")
        again = create_run(self.store, strategy, client_id="idempotent-run-001")
        self.assertEqual(again["jobId"], first["jobId"])
        self.assertTrue(again["replayed"])
        self.assertEqual(len([path for path in self.root.glob("bt_*")]), 1)
        with self.assertRaises(backtest_jobs.JobError) as caught:
            create_run(self.store, strategy, client_id="idempotent-run-001",
                       params={"capital": 200000})
        self.assertEqual(caught.exception.code, "REQUEST_CONFLICT")

    def test_code_change_actually_changes_fills_and_result(self):
        strategy = make_strategy(self.store.strategies, code=CODE_A)
        first = self.create_and_run(strategy, client_id="code-change-run-001")
        self.store.strategies.add_version(strategy["strategyId"], {"code": CODE_B, "note": "换代码"})
        detail = self.store.strategies.get(strategy["strategyId"])
        second = self.create_and_run(detail, client_id="code-change-run-002")
        first_result = self.store.result(first["jobId"])[1]
        second_result = self.store.result(second["jobId"])[1]
        self.assertNotEqual(first_result["ledgerHash"], second_result["ledgerHash"])
        self.assertNotEqual(first_result["resultHash"], second_result["resultHash"])
        self.assertEqual(len(first_result["ledger"]["fills"]), 2)
        self.assertEqual(len(second_result["ledger"]["fills"]), 1,
                         "the changed on_bar must change the fills, not reuse the old engine")
        self.assertEqual(first["strategy"]["version"], 1)
        self.assertEqual(second["strategy"]["version"], 2)
        self.assertNotEqual(first["strategy"]["sourceVersionId"],
                            second["strategy"]["sourceVersionId"])

    def test_zero_fill_run_publishes_a_real_zero_ledger(self):
        strategy = make_strategy(self.store.strategies, code=CODE_LOG_ONLY)
        done = self.create_and_run(strategy)
        self.assertEqual(done["state"], "succeeded")
        result = self.store.result(done["jobId"])[1]
        self.assertEqual(result["ledger"]["fills"], [])
        self.assertEqual(result["ledger"]["completedTrades"], [])
        self.assertEqual(result["metrics"]["fillCount"], 0)
        self.assertTrue(result["ledger"]["availability"]["fills"])
        self.assertAlmostEqual(result["metrics"]["finalEquity"], 100000.0)
        self.assertTrue(result["availability"]["ledger"])

    def test_open_position_run_keeps_the_entry_fill_and_marks_holdings(self):
        strategy = make_strategy(self.store.strategies, code=CODE_OPEN_POSITION)
        done = self.create_and_run(strategy)
        result = self.store.result(done["jobId"])[1]
        ledger = result["ledger"]
        self.assertEqual(len(ledger["fills"]), 1)
        self.assertEqual(ledger["fills"][0]["side"], "buy")
        self.assertEqual(ledger["completedTrades"], [])
        last = ledger["positions"][-1]
        self.assertGreater(last["shares"], 0)
        self.assertEqual(ledger["symbolSummary"][0]["sharesOpen"], last["shares"])
        self.assertGreater(ledger["account"]["unrealizedPnl"], 0)
        self.assertTrue(ledger["reconciliation"]["ok"])

    def test_cancel_before_execution_publishes_nothing(self):
        strategy = make_strategy(self.store.strategies)
        job = create_run(self.store, strategy, client_id="cancel-run-0001")
        self.store.cancel(job["jobId"])
        done = run_job(self.store, job["jobId"])
        self.assertEqual(done["state"], "cancelled")
        self.assertEqual(done["stage"], "cancelled")
        self.assertFalse(done["availability"]["ledger"])
        directory = self.store.job_dir(job["jobId"])
        self.assertFalse((directory / "result.json").exists())
        self.assertFalse((directory / "workbench" / "ledger.json").exists())

    def test_timeout_fails_without_publishing_a_result(self):
        strategy = make_strategy(
            self.store.strategies, code='def on_bar(ctx):\n    while True:\n        pass\n')
        store = sync_store(self.root, timeout=1)
        job = create_run(store, strategy, client_id="timeout-run-0001")
        done = run_job(store, job["jobId"])
        self.assertEqual(done["state"], "failed")
        self.assertEqual(done["error"]["code"], "TIMEOUT")
        directory = store.job_dir(job["jobId"])
        self.assertFalse((directory / "result.json").exists())
        self.assertFalse(done["availability"]["ledger"])
        self.assertIn("TIMEOUT", (directory / "run.log").read_text(encoding="utf-8"))

    def test_strategy_error_has_line_and_publishes_nothing(self):
        code = 'def on_bar(ctx):\n    raise ValueError("策略计算出错")\n'
        strategy = make_strategy(self.store.strategies, code=code)
        done = self.create_and_run(strategy)
        self.assertEqual(done["state"], "failed")
        self.assertEqual(done["error"]["code"], "STRATEGY_ERROR")
        self.assertEqual(done["error"]["line"], 2)
        self.assertIn("策略计算出错", done["error"]["message"])
        self.assertFalse((self.store.job_dir(done["jobId"]) / "result.json").exists())

    def test_data_failure_never_publishes_a_result(self):
        def broken(code, start, end):
            raise backtest_jobs.DataError("DATA_UNAVAILABLE", "行情接口不可用")
        store = sync_store(self.root, fetcher=broken)
        strategy = make_strategy(store.strategies)
        job = create_run(store, strategy, client_id="data-failure-001")
        done = run_job(store, job["jobId"])
        self.assertEqual(done["state"], "failed")
        self.assertEqual(done["error"]["code"], "DATA_UNAVAILABLE")
        self.assertFalse((store.job_dir(job["jobId"]) / "result.json").exists())

    def test_benchmark_run_publishes_index_series_and_comparison(self):
        strategy = make_strategy(self.store.strategies)
        done = self.create_and_run(strategy, params={"benchmark": "csi300"},
                                   client_id="benchmark-run-0001")
        self.assertEqual(done["state"], "succeeded", done["error"])
        result = self.store.result(done["jobId"])[1]
        self.assertEqual(result["index"]["id"], "csi300")
        self.assertEqual(result["index"]["name"], "沪深300")
        self.assertIn("indexEquity", result["ledger"]["equity"][0])
        self.assertIn("indexReturn", result["metrics"])
        self.assertIn("returnDifferencePct", result["metrics"])
        self.assertTrue(result["availability"]["benchmark"])
        self.assertTrue(result["ledger"]["availability"]["benchmark"])
        equity_csv = self.store.export_csv(done["jobId"], "equity")[1].decode("utf-8")
        self.assertIn("indexEquity", equity_csv.splitlines()[0])
        info = self.store.workbench(done["jobId"])
        self.assertEqual(info["benchmark"]["id"], "csi300")

    def test_legacy_fixed_jobs_keep_their_structure_and_never_get_a_fake_ledger(self):
        legacy = self.store.create(dict(LEGACY_REQUEST))
        legacy_done = run_job(self.store, legacy["jobId"])
        directory = self.store.job_dir(legacy["jobId"])
        legacy_result_bytes = (directory / "result.json").read_bytes()
        self.assertEqual(legacy_done["kind"], "fixed")
        self.assertFalse(legacy_done["availability"]["ledger"])
        _job, legacy_result = self.store.result(legacy["jobId"])
        self.assertNotIn("ledger", legacy_result, "old result shape must not gain a ledger")
        info = self.store.workbench(legacy["jobId"])
        self.assertEqual(info["kind"], "fixed")
        self.assertFalse(info["source"]["available"])
        self.assertFalse(info["availability"]["ledger"])
        self.assertIsNone(info["ledgerSummary"])
        with self.assertRaises(backtest_jobs.JobError) as caught:
            self.store.export_csv(legacy["jobId"], "fills")
        self.assertEqual(caught.exception.code, "LEDGER_NOT_RECORDED")

        # A later workbench run must not rewrite the old fixed-engine result.
        strategy = make_strategy(self.store.strategies)
        self.create_and_run(strategy)
        self.assertEqual((directory / "result.json").read_bytes(), legacy_result_bytes)

    def test_job_list_carries_kind_stage_and_strategy(self):
        strategy = make_strategy(self.store.strategies)
        workbench_job = self.create_and_run(strategy)
        legacy_job = run_job(self.store, self.store.create(dict(LEGACY_REQUEST))["jobId"])
        jobs = {job["jobId"]: job for job in self.store.list()}
        self.assertEqual(jobs[workbench_job["jobId"]]["kind"], "workbench")
        self.assertEqual(jobs[workbench_job["jobId"]]["stage"], "published")
        self.assertEqual(jobs[workbench_job["jobId"]]["strategy"]["name"], "工作台测试策略")
        self.assertEqual(jobs[legacy_job["jobId"]]["kind"], "fixed")
        self.assertIsNone(jobs[legacy_job["jobId"]]["strategy"])

    def test_exported_notebook_recomputes_the_same_ledger_hash(self):
        strategy = make_strategy(self.store.strategies)
        done = self.create_and_run(strategy)
        directory = self.store.job_dir(done["jobId"])
        result_before = (directory / "result.json").read_bytes()
        manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
        script = (
            "import json\n"
            "notebook = json.loads(open('strategy.ipynb', encoding='utf-8').read())\n"
            "namespace = {}\n"
            "for index in (1, 2):\n"
            "    exec(compile(''.join(notebook['cells'][index]['source']), 'cell', 'exec'), namespace)\n"
            "print(json.dumps(json.loads(open('notebook_run.json', encoding='utf-8').read())))\n")
        completed = subprocess.run([sys.executable, "-c", script], cwd=directory,
                                   capture_output=True, text=True, timeout=120)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        run = json.loads(completed.stdout.strip().splitlines()[-1])
        self.assertTrue(run["matches"])
        self.assertEqual(run["ledgerHash"], manifest["ledgerHash"])
        self.assertEqual(run["dataHash"], manifest["data"]["hash"])
        self.assertEqual(run["fillCount"], 2)
        self.assertEqual((directory / "result.json").read_bytes(), result_before,
                         "running the exported notebook must not rewrite the published result")


def _drift_bars():
    """Deterministic 519 weekday bars that trigger a long MA3/10 fill chain.

    Six-decimal rounding of each fill's cash can accumulate a few 1e-6 yuan of
    drift; reconciliation must not reject a valid strategy for that.
    """
    bars, day, index = [], dt.date(2022, 1, 4), 0
    while len(bars) < 519:
        if day.weekday() < 5:
            close = round(100.0 + 14.0 * math.sin(2.0 * math.pi * index / 51.0)
                          + 9.0 * math.sin(2.0 * math.pi * index / 17.0 + 0.7)
                          + 0.01 * index, 2)
            previous = bars[-1]["close"] if bars else close
            open_ = round(previous * (1.0 + 0.004 * math.sin(index * 1.7)), 2)
            bars.append({"date": day.isoformat(), "open": open_, "close": close,
                         "high": round(max(open_, close) + 0.3, 2),
                         "low": round(min(open_, close) - 0.3, 2),
                         "volume": 9000.0})
            index += 1
        day += dt.timedelta(days=1)
    return bars


class ReconciliationToleranceRegressionTests(unittest.TestCase):
    """A valid long fill chain must not fail the publish gate on 1e-6 drift."""

    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.bars = _drift_bars()
        self.root = Path(self.tmp.name) / "backtests"
        self.store = sync_store(
            self.root,
            fetcher=lambda code, start, end: [dict(bar) for bar in self.bars
                                             if start <= bar["date"] <= end],
            benchmark_fetcher=lambda benchmark_id, start, end: [])

    def test_ma3_ma10_rounding_chain_is_published_not_rejected(self):
        source = strategy_store.DEFAULT_TEMPLATE.replace('"fast": 5, "slow": 20',
                                                         '"fast": 3, "slow": 10')
        self.assertNotEqual(source, strategy_store.DEFAULT_TEMPLATE)
        strategy = make_strategy(self.store.strategies, code=source, name="容差回归策略")
        params = {"code": "600519", "start": self.bars[0]["date"], "end": self.bars[-1]["date"],
                  "capital": 1000000, "commissionBps": 3, "stampDutyBps": 5, "slippageBps": 2}
        job = create_run(self.store, strategy, client_id="reconciliation-tolerance-1",
                         params=params)
        self.store._run(job["jobId"])
        job = self.store.get(job["jobId"])
        self.assertEqual(job["state"], "succeeded", job.get("error"))
        _job, result = self.store.result(job["jobId"])
        ledger = result["ledger"]
        self.assertTrue(ledger["reconciliation"]["ok"])
        self.assertGreater(ledger["metrics"]["fillCount"], 10)


class QuietHandler(server.Handler):
    def log_message(self, *args):
        pass


class HttpTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = sync_store(Path(self.tmp.name) / "backtests")
        self.backtests = patch.object(server, "BACKTESTS", self.store)
        self.backtests.start()
        self.addCleanup(self.backtests.stop)
        self.lab = patch.object(server, "LAB_DEMO", None)
        self.lab.start()
        self.addCleanup(self.lab.stop)
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        self.httpd.daemon_threads = True
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.base = "http://127.0.0.1:%d" % self.httpd.server_port
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)

    def request(self, path, method="GET", body=None, headers=None):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        request_headers = {"Content-Type": "application/json", **(headers or {})}
        try:
            with urlopen(Request(self.base + path, data=data, headers=request_headers,
                                 method=method), timeout=30) as response:
                return response.status, response.headers.get("Content-Type"), response.read()
        except HTTPError as error:
            try:
                return error.code, error.headers.get("Content-Type"), error.read()
            finally:
                error.close()

    def json_at(self, path, method="GET", body=None, headers=None):
        status, _ctype, raw = self.request(path, method, body, headers)
        return status, json.loads(raw.decode("utf-8"))

    def test_workbench_status_describes_the_real_boundary(self):
        status, body = self.json_at("/api/backtest/workbench/status")
        self.assertEqual(status, 200)
        self.assertTrue(body["available"])
        self.assertEqual(body["execution"]["mode"], "subprocess")
        self.assertTrue(body["execution"]["launchedOutsideWebProcess"])
        self.assertIn("math", body["allowedImports"])
        self.assertIn("sandboxBoundary", body)
        self.assertFalse(body["lab"]["available"])
        self.assertTrue(body["notebook"]["export"])
        self.assertIn("on_bar(ctx)", body["template"]["code"])
        self.assertEqual(body["dataContract"]["strategy"]["id"], "ma_cross_v1")

    def test_strategy_and_validate_routes(self):
        status, body = self.json_at("/api/backtest/strategies", "POST",
                                    {"name": "HTTP 策略", "description": "d", "code": CODE_A})
        self.assertEqual(status, 201, body)
        strategy = body["strategy"]
        self.assertEqual(strategy["name"], "HTTP 策略")
        version = strategy["versions"][0]
        self.assertIn("code", version)
        status, body = self.json_at("/api/backtest/strategies")
        self.assertEqual(status, 200)
        self.assertTrue(any(item["strategyId"] == strategy["strategyId"]
                            for item in body["strategies"]))
        self.assertNotIn("code", body["strategies"][0]["versions"][0])
        status, body = self.json_at("/api/backtest/strategies/%s" % strategy["strategyId"])
        self.assertEqual(status, 200)
        self.assertIn("code", body["strategy"]["versions"][0])
        status, body = self.json_at(
            "/api/backtest/strategies/%s/versions" % strategy["strategyId"], "POST",
            {"code": CODE_B, "note": "HTTP 第二版"})
        self.assertEqual(status, 201, body)
        self.assertEqual(body["version"]["version"], 2)
        status, body = self.json_at(
            "/api/backtest/strategies/%s/versions/%s" % (
                strategy["strategyId"], version["sourceVersionId"]))
        self.assertEqual(status, 200)
        self.assertEqual(body["version"]["code"], CODE_A)

        status, body = self.json_at("/api/backtest/strategies", "POST",
                                    {"name": "坏", "code": "def on_bar(ctx:\n"})
        self.assertEqual(status, 400)
        self.assertEqual(body["code"], "INVALID_STRATEGY_SOURCE")
        self.assertIn("line", body["errors"][0])

        status, body = self.json_at("/api/backtest/validate", "POST", {"code": CODE_A})
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"])
        self.assertTrue(body["interface"]["on_bar"])
        self.assertEqual(body["imports"], [])
        status, body = self.json_at("/api/backtest/validate", "POST",
                                    {"code": "def on_bar(ctx):\n    return (\n"})
        self.assertEqual(status, 200)
        self.assertFalse(body["ok"])
        self.assertGreaterEqual(body["errors"][0]["line"], 1)
        status, body = self.json_at("/api/backtest/validate", "POST",
                                    {"code": CODE_A, "params": dict(PARAMS)})
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"])
        self.assertEqual(body["confirmation"]["codeSha256"], version["codeSha256"])
        self.assertTrue(body["confirmation"]["paramsDigest"])

    def test_workbench_run_over_http(self):
        _status, created = self.json_at(
            "/api/backtest/strategies", "POST",
            {"name": "HTTP 运行策略", "code": CODE_A})
        strategy = created["strategy"]
        version = strategy["versions"][0]
        _status, validation = self.json_at(
            "/api/backtest/validate", "POST", {"code": CODE_A, "params": dict(PARAMS)})
        status, body = self.json_at("/api/backtest/workbench/jobs", "POST", {
            "clientRequestId": "http-workbench-0001",
            "strategyId": strategy["strategyId"],
            "sourceVersionId": version["sourceVersionId"],
            "confirmed": True,
            "confirmation": {"sourceVersionId": version["sourceVersionId"],
                             "codeSha256": validation["codeSha256"],
                             "paramsDigest": validation["confirmation"]["paramsDigest"]},
            "params": dict(PARAMS),
        })
        self.assertEqual(status, 201, body)
        job_id = body["job"]["jobId"]
        self.store._run(job_id)
        status, body = self.json_at("/api/backtest/jobs/%s" % job_id)
        self.assertEqual(status, 200)
        self.assertEqual(body["job"]["state"], "succeeded")
        self.assertEqual(body["job"]["kind"], "workbench")
        self.assertEqual(body["job"]["stage"], "published")
        self.assertIsNotNone(body["job"]["summary"])
        status, body = self.json_at("/api/backtest/jobs/%s/result" % job_id)
        self.assertEqual(status, 200, body)
        self.assertTrue(body["availability"]["ledger"])
        self.assertIn("ledger", body)
        self.assertTrue(body["ledger"]["reconciliation"]["ok"])
        self.assertIn("ledger", body["result"])
        status, body = self.json_at("/api/backtest/jobs/%s/workbench" % job_id)
        self.assertEqual(status, 200)
        self.assertTrue(body["source"]["available"])
        self.assertEqual(body["source"]["code"], CODE_A)
        self.assertTrue(body["availability"]["ledger"])
        self.assertEqual(body["ledgerSummary"]["fills"], 2)
        status, market = self.json_at("/api/backtest/jobs/%s/market" % job_id)
        self.assertEqual(status, 200)
        self.assertEqual(market["bars"], BARS)
        status, ctype, raw = self.request("/api/backtest/jobs/%s/export?kind=fills" % job_id)
        self.assertEqual(status, 200)
        self.assertIn("text/csv", ctype)
        self.assertIn("fillId", raw.decode("utf-8"))
        status, body = self.json_at("/api/backtest/jobs/%s/export?kind=bogus" % job_id)
        self.assertEqual(status, 400)
        status, _ctype, _raw = self.request(
            "/api/backtest/workbench/jobs", "POST",
            {"confirmed": True}, {"Origin": "http://evil.example"})
        self.assertEqual(status, 403)

    def test_http_legacy_result_adds_only_availability(self):
        status, body = self.json_at("/api/backtest/jobs", "POST", dict(LEGACY_REQUEST))
        self.assertEqual(status, 201)
        job_id = body["job"]["jobId"]
        self.store._run(job_id)
        status, body = self.json_at("/api/backtest/jobs/%s/result" % job_id)
        self.assertEqual(status, 200)
        self.assertFalse(body["availability"]["ledger"])
        self.assertNotIn("ledger", body)
        self.assertIn("resultHash", body["result"])
        status, body = self.json_at("/api/backtest/jobs/%s/workbench" % job_id)
        self.assertEqual(status, 200)
        self.assertFalse(body["source"]["available"])
        self.assertFalse(body["availability"]["ledger"])
        self.assertIsNone(body["ledgerSummary"])
        status, body = self.json_at("/api/backtest/jobs/%s/export?kind=fills" % job_id)
        self.assertEqual(status, 409)
        self.assertEqual(body["code"], "LEDGER_NOT_RECORDED")
        status, body = self.json_at("/api/backtest/jobs")
        kinds = {job["jobId"]: job for job in body["jobs"]}
        self.assertEqual(kinds[job_id]["kind"], "fixed")


if __name__ == "__main__":
    unittest.main()
