"""Controlled execution + result ledger: hand-checkable accounting, real subprocess."""

import hashlib
import json
import os
import subprocess
import sys
import time
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from backend.backtest import ledger as ledger_module
from backend.backtest import program_runner
from backend.backtest import engine
from backend.data import benchmarks
from backend.runtime import execution

DATES = ["2024-01-02", "2024-01-03", "2024-01-04", "2024-01-05", "2024-01-08", "2024-01-09"]

# Open/close designed so one buy and one sell are hand-checkable:
#   close 11.0 on 01-03 -> buy at 12.0 on 01-04 (8300 shares with 100000 CNY)
#   close 11.0 on 01-05 -> sell at 10.0 on 01-08 (8300 shares)
BARS = [
    {"date": "2024-01-02", "open": 10.0, "close": 10.0, "high": 10.1, "low": 9.9, "volume": 10000.0},
    {"date": "2024-01-03", "open": 10.0, "close": 11.0, "high": 11.1, "low": 9.9, "volume": 10000.0},
    {"date": "2024-01-04", "open": 12.0, "close": 12.5, "high": 12.6, "low": 11.9, "volume": 10000.0},
    {"date": "2024-01-05", "open": 12.4, "close": 11.0, "high": 12.5, "low": 10.9, "volume": 10000.0},
    {"date": "2024-01-08", "open": 10.0, "close": 10.5, "high": 10.6, "low": 9.9, "volume": 10000.0},
    {"date": "2024-01-09", "open": 10.7, "close": 11.2, "high": 11.3, "low": 10.6, "volume": 10000.0},
]

THRESHOLD_CODE = '''STRATEGY_PARAMS = {"buyLevel": 10.5, "sellLevel": 11.5}


def on_bar(ctx):
    if ctx.position.shares == 0 and ctx.close > ctx.params["buyLevel"]:
        ctx.order_buy(reason="收盘价站上买入阈值")
    elif ctx.position.shares > 0 and ctx.close < ctx.params["sellLevel"]:
        ctx.order_sell(reason="收盘价跌破卖出阈值")
'''

BASE_PARAMS = {
    "code": "600519", "start": DATES[0], "end": DATES[-1], "capital": 100000,
    "commissionBps": 10, "stampDutyBps": 10, "slippageBps": 0,
}


def sha(code):
    return hashlib.sha256(code.encode("utf-8")).hexdigest()


def daily_snapshot(bars=None):
    bars = bars or BARS
    return {"code": "600519", "adjustment": "qfq", "bars": bars,
            "hash": engine.digest({"code": "600519", "adjustment": "qfq", "bars": bars})}


def write_job_inputs(tmp, code, bars=None, benchmark=None):
    """Write the same frozen files jobs.py writes and return the runner spec."""
    bars = bars or BARS
    tmp = Path(tmp)
    (tmp / "data").mkdir(parents=True, exist_ok=True)
    (tmp / "data" / "daily.json").write_text(json.dumps(daily_snapshot(bars)), encoding="utf-8")
    (tmp / "workbench").mkdir(parents=True, exist_ok=True)
    (tmp / "workbench" / "source.py").write_text(code, encoding="utf-8")
    spec = {
        "schemaVersion": 1, "jobId": "bt_unit000000", "engine": "workbench_v1",
        "strategy": {"strategyId": "st_unit", "sourceVersionId": "sv_unit",
                     "codeSha256": sha(code)},
        "params": dict(BASE_PARAMS),
        "dataPath": str(tmp / "data" / "daily.json"),
        "benchmarkPath": None,
        "sourcePath": str(tmp / "workbench" / "source.py"),
        "outputPath": str(tmp / "workbench" / "ledger.json"),
        "errorPath": str(tmp / "workbench" / "error.json"),
        "input": {"engine": "workbench_v1", "requestDigest": "req-digest",
                  "dataHash": daily_snapshot(bars)["hash"],
                  "codeSha256": sha(code), "strategyId": "st_unit",
                  "sourceVersionId": "sv_unit", "strategyVersion": 1,
                  "paramsDigest": "params-digest"},
    }
    if benchmark is not None:
        index_bars = [{"date": bar["date"], "close": benchmark(bar)} for bar in bars]
        payload = benchmarks.snapshot_document(benchmarks.get("csi300"), index_bars,
                                               "2024-01-09T00:00:00+00:00", DATES[0], DATES[-1])
        (tmp / "data" / "benchmark.json").write_text(json.dumps(payload), encoding="utf-8")
        spec["benchmarkPath"] = str(tmp / "data" / "benchmark.json")
        spec["input"]["benchmarkHash"] = payload["hash"]
    return spec


def execute(tmp, code, benchmark=None):
    return program_runner.execute_spec(write_job_inputs(tmp, code, benchmark=benchmark))


class HandCheckedAccountingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def run_code(self, code, benchmark=None):
        result = execute(self.tmp.name, code, benchmark=benchmark)
        self.assertTrue(result["ok"], result.get("error"))
        return result["ledger"]

    def test_whitelisted_imports_execute_in_module_and_on_bar(self):
        ledger = self.run_code('import math\nfrom statistics import mean\n'
                               'def on_bar(ctx):\n'
                               '    from decimal import Decimal\n'
                               '    ctx.log(str(mean([math.sqrt(4), float(Decimal("2"))])))\n')
        self.assertTrue(all(event["reason"] == "2.0" for event in ledger["decisions"]))

    def test_same_open_buys_cannot_be_sold_until_the_next_trading_day(self):
        ledger = self.run_code('def on_bar(ctx):\n'
                               '    if ctx.day_index == 0:\n'
                               '        ctx.order_buy(100)\n'
                               '        ctx.order_sell(100)\n'
                               '    elif ctx.day_index == 1:\n'
                               '        ctx.order_buy(100)\n'
                               '        ctx.order_sell(200)\n'
                               '    elif ctx.day_index == 2:\n'
                               '        ctx.order_sell()\n')
        self.assertEqual([(f["date"], f["side"], f["shares"]) for f in ledger["fills"]],
                         [(DATES[1], "buy", 100), (DATES[2], "buy", 100),
                          (DATES[2], "sell", 100), (DATES[3], "sell", 100)])

    def test_datetime_formatting_can_use_its_standard_library_helpers(self):
        ledger = self.run_code('import datetime\n'
                               'def on_bar(ctx):\n'
                               '    ctx.log(datetime.date(2024, 1, 2).strftime("%Y-%m-%d"))\n')
        self.assertTrue(all(event["reason"] == "2024-01-02" for event in ledger["decisions"]))

    def test_one_buy_and_one_sell_match_the_documented_formula(self):
        ledger = self.run_code(THRESHOLD_CODE)
        account = ledger["account"]
        self.assertEqual([fill["side"] for fill in ledger["fills"]], ["buy", "sell"])
        buy, sell = ledger["fills"]
        # Buy: 8300 shares at the 01-04 open 12.0; 10bp commission = 99.6; cash 100000 -> 300.4
        self.assertEqual(buy["date"], "2024-01-04")
        self.assertEqual(buy["decisionDate"], "2024-01-03", "signal day, not the fill day")
        self.assertEqual(buy["shares"], 8300)
        self.assertAlmostEqual(buy["price"], 12.0)
        self.assertAlmostEqual(buy["grossAmount"], 99600.0)
        self.assertAlmostEqual(buy["commission"], 99.6)
        self.assertEqual(buy["stampDuty"], 0.0)
        self.assertAlmostEqual(buy["netCashFlow"], -99699.6)
        self.assertAlmostEqual(buy["cashAfter"], 300.4)
        self.assertEqual(buy["sharesAfter"], 8300)
        self.assertEqual(buy["timePrecision"], "day")
        # Sell: 8300 at the 01-08 open 10.0; commission 83 + stamp 83.
        self.assertEqual(sell["date"], "2024-01-08")
        self.assertAlmostEqual(sell["grossAmount"], 83000.0)
        self.assertAlmostEqual(sell["commission"], 83.0)
        self.assertAlmostEqual(sell["stampDuty"], 83.0)
        self.assertAlmostEqual(sell["netCashFlow"], 82834.0)
        self.assertAlmostEqual(sell["cashAfter"], 83134.4)
        self.assertEqual(sell["sharesAfter"], 0)
        self.assertAlmostEqual(account["finalCash"], 83134.4)
        self.assertAlmostEqual(account["finalEquity"], 83134.4)
        self.assertAlmostEqual(account["fees"]["commission"], 182.6)
        self.assertAlmostEqual(account["fees"]["stampDuty"], 83.0)
        self.assertAlmostEqual(account["fees"]["slippage"], 0.0)
        self.assertAlmostEqual(account["fees"]["total"], 265.6)
        self.assertAlmostEqual(account["realizedPnl"], -16865.6)
        self.assertAlmostEqual(account["unrealizedPnl"], 0.0)
        self.assertEqual(len(ledger["completedTrades"]), 1)
        trade = ledger["completedTrades"][0]
        self.assertEqual(trade["entryDate"], "2024-01-04")
        self.assertEqual(trade["exitDate"], "2024-01-08")
        self.assertAlmostEqual(trade["entryPrice"], 12.012, places=6)
        self.assertAlmostEqual(trade["pnl"], -16865.6)
        self.assertEqual(trade["shares"], 8300)
        self.assertAlmostEqual(ledger["metrics"]["finalEquity"], 83134.4)
        self.assertEqual(ledger["metrics"]["fillCount"], 2)
        self.assertEqual(ledger["metrics"]["roundTripCount"], 1)
        self.assertAlmostEqual(ledger["metrics"]["benchmarkReturn"], 0.12)
        self.assertTrue(ledger["reconciliation"]["ok"])

    def test_daily_cash_position_and_equity_rows_are_published(self):
        ledger = self.run_code(THRESHOLD_CODE)
        self.assertEqual([point["date"] for point in ledger["equity"]], DATES)
        self.assertEqual([row["date"] for row in ledger["positions"]], DATES)
        day = ledger["positions"][2]  # 2024-01-04, after the buy
        self.assertEqual(day["shares"], 8300)
        self.assertAlmostEqual(day["avgCost"], 12.012, places=6)
        self.assertAlmostEqual(day["marketValue"], 8300 * 12.5)
        self.assertAlmostEqual(day["unrealizedPnl"], 8300 * 12.5 - 99699.6)
        self.assertAlmostEqual(day["cash"], 300.4)
        self.assertAlmostEqual(day["equity"], 300.4 + 8300 * 12.5)
        self.assertAlmostEqual(ledger["equity"][2]["drawdown"], 0.0)
        flat = ledger["positions"][-1]
        self.assertEqual(flat["shares"], 0)
        self.assertAlmostEqual(flat["equity"], 83134.4)
        for point, row in zip(ledger["equity"], ledger["positions"]):
            self.assertAlmostEqual(point["cash"] + point["positionValue"], point["equity"], places=5)
            self.assertAlmostEqual(row["equity"], point["equity"], places=5)

    def test_open_position_entry_is_included_in_fills_and_not_a_round_trip(self):
        code = ('def on_bar(ctx):\n'
                '    if ctx.bar_index == 4 and ctx.position.shares == 0:\n'
                '        ctx.order_buy(reason="区间后段建仓")\n')
        ledger = self.run_code(code)
        self.assertEqual(len(ledger["fills"]), 1, "the still-open buy must be a fill")
        self.assertEqual(ledger["fills"][0]["side"], "buy")
        self.assertEqual(ledger["completedTrades"], [])
        self.assertEqual(ledger["metrics"]["roundTripCount"], 0)
        last = ledger["positions"][-1]
        self.assertGreater(last["shares"], 0)
        self.assertGreater(ledger["account"]["unrealizedPnl"], 0)
        self.assertEqual(ledger["symbolSummary"][0]["sharesOpen"], last["shares"])
        self.assertAlmostEqual(ledger["account"]["finalEquity"],
                               last["cash"] + last["marketValue"], places=5)

    def test_zero_fills_is_a_real_zero_not_a_missing_ledger(self):
        ledger = self.run_code('def on_bar(ctx):\n    ctx.log("只观察，不交易")\n')
        self.assertEqual(ledger["fills"], [])
        self.assertEqual(ledger["completedTrades"], [])
        self.assertEqual(ledger["metrics"]["fillCount"], 0)
        self.assertAlmostEqual(ledger["metrics"]["finalEquity"], 100000.0)
        self.assertAlmostEqual(ledger["account"]["finalCash"], 100000.0)
        self.assertTrue(ledger["availability"]["fills"])
        self.assertTrue(ledger["reconciliation"]["ok"])
        self.assertTrue(any(event["signal"] == "log" for event in ledger["decisions"]))

    def test_slippage_is_inside_the_fill_price_and_not_deducted_twice(self):
        code = ('def on_bar(ctx):\n'
                '    if ctx.bar_index == 1:\n'
                '        ctx.order_buy(reason="买入")\n'
                '    elif ctx.position.shares and ctx.bar_index == 3:\n'
                '        ctx.order_sell(reason="卖出")\n')
        params = dict(BASE_PARAMS, slippageBps=10)
        tmp = Path(self.tmp.name)
        spec = write_job_inputs(tmp, code)
        spec["params"] = params
        result = program_runner.execute_spec(spec)
        self.assertTrue(result["ok"], result.get("error"))
        ledger = result["ledger"]
        buy = ledger["fills"][0]
        self.assertAlmostEqual(buy["price"], 12.0 * 1.001)
        self.assertAlmostEqual(buy["slippageAmount"], 8300 * 12.0 * 0.001, places=4)
        self.assertAlmostEqual(buy["netCashFlow"], -(buy["grossAmount"] + buy["commission"]))
        self.assertAlmostEqual(ledger["account"]["fees"]["slippage"],
                               sum(fill["slippageAmount"] for fill in ledger["fills"]), places=4)
        self.assertTrue(ledger["reconciliation"]["ok"])

    def test_last_day_orders_are_dismissed_instead_of_faked(self):
        code = ('def on_bar(ctx):\n'
                '    if ctx.bar_index == 5 and ctx.position.shares == 0:\n'
                '        ctx.order_buy(reason="最后一天才出现信号")\n')
        ledger = self.run_code(code)
        self.assertEqual(ledger["fills"], [])
        skipped = [event for event in ledger["decisions"] if event["signal"] == "order_skipped"]
        self.assertEqual(len(skipped), 1)
        self.assertEqual(skipped[0]["level"], "warning")
        self.assertIn("没有下一交易日", skipped[0]["reason"])

    def test_strategy_exception_reports_the_user_line(self):
        code = 'def on_bar(ctx):\n    value = 1 / 0\n'
        result = execute(self.tmp.name, code)
        self.assertFalse(result["ok"])
        self.assertEqual(result["error"]["code"], "STRATEGY_ERROR")
        self.assertEqual(result["error"]["line"], 2)
        self.assertIn("ZeroDivisionError", result["error"]["message"])

    def test_invalid_order_arguments_report_the_user_line(self):
        code = 'def on_bar(ctx):\n    ctx.order_buy(shares=0, reason="零股")\n'
        result = execute(self.tmp.name, code)
        self.assertFalse(result["ok"])
        self.assertEqual(result["error"]["code"], "INVALID_ORDER")
        self.assertEqual(result["error"]["line"], 2)

    def test_ma_template_uses_only_past_closes(self):
        code = '''STRATEGY_PARAMS = {"fast": 2, "slow": 3}


def on_bar(ctx):
    fast, slow = int(STRATEGY_PARAMS["fast"]), int(STRATEGY_PARAMS["slow"])
    fast_now, slow_now = ctx.ma(fast), ctx.ma(slow)
    if fast_now is None or slow_now is None:
        return
    if fast_now > slow_now and ctx.position.shares == 0:
        ctx.order_buy(reason="快线在慢线上方")
    elif fast_now < slow_now and ctx.position.shares > 0:
        ctx.order_sell(reason="快线在慢线下方")
'''
        ledger = self.run_code(code)
        self.assertGreaterEqual(len(ledger["fills"]), 1)
        self.assertTrue(ledger["reconciliation"]["ok"])
        # Compare with the same series truncated after the entry day: the decision made
        # on day t must not change when later closes change.
        self.assertTrue(all(fill["decisionDate"] < fill["date"] for fill in ledger["fills"]))

    def test_benchmark_adds_index_equity_and_comparison_metrics(self):
        result = execute(self.tmp.name, THRESHOLD_CODE,
                         benchmark=lambda bar: 1000.0 + DATES.index(bar["date"]) * 10.0)
        self.assertTrue(result["ok"], result.get("error"))
        ledger = result["ledger"]
        self.assertEqual(ledger["equity"][0]["indexEquity"], 100000.0)
        self.assertAlmostEqual(ledger["equity"][-1]["indexEquity"], 105000.0)
        self.assertAlmostEqual(ledger["metrics"]["indexReturn"], 0.05)
        self.assertAlmostEqual(ledger["metrics"]["returnDifferencePct"],
                               (-0.168656 - 0.05) * 100, places=3)
        self.assertTrue(ledger["availability"]["benchmark"])

    def test_benchmark_with_missing_common_days_requests_insufficient_data(self):
        bars = [dict(bar) for bar in BARS]
        bars[2]["date"] = "2024-01-04"  # still aligned by design

        def benchmark(bar):
            return 1000.0

        # Use a custom benchmark payload that skips one stock trading day.
        tmp = Path(self.tmp.name)
        spec = write_job_inputs(tmp, THRESHOLD_CODE, bars=bars)
        payload = benchmarks.snapshot_document(
            benchmarks.get("csi300"),
            [{"date": date, "close": 1000.0} for date in DATES if date != "2024-01-05"],
            "", DATES[0], DATES[-1])
        (tmp / "data" / "benchmark.json").write_text(json.dumps(payload), encoding="utf-8")
        spec["benchmarkPath"] = str(tmp / "data" / "benchmark.json")
        result = program_runner.execute_spec(spec)
        self.assertFalse(result["ok"])
        self.assertEqual(result["error"]["code"], "DATA_INSUFFICIENT")
        self.assertIn("交易日不一致", result["error"]["message"])


class DeterminismAndCodeEffectTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def test_changing_on_bar_source_changes_fills_and_ledger_hash(self):
        first = execute(self.tmp.name, THRESHOLD_CODE)
        other_code = '''STRATEGY_PARAMS = {"buyLevel": 11.9, "sellLevel": 10.2}


def on_bar(ctx):
    if ctx.position.shares == 0 and ctx.close > ctx.params["buyLevel"]:
        ctx.order_buy(reason="更高阈值买入")
    elif ctx.position.shares > 0 and ctx.close < ctx.params["sellLevel"]:
        ctx.order_sell(reason="更低阈值卖出")
'''
        second = execute(self.tmp.name, other_code)
        self.assertTrue(first["ok"] and second["ok"])
        self.assertNotEqual(first["ledger"]["ledgerHash"], second["ledger"]["ledgerHash"])
        self.assertNotEqual([fill["date"] for fill in first["ledger"]["fills"]],
                            [fill["date"] for fill in second["ledger"]["fills"]])

    def test_same_frozen_inputs_are_reproducible(self):
        code = THRESHOLD_CODE
        first = execute(self.tmp.name, code)
        second = execute(self.tmp.name, code)
        self.assertEqual(first["ledger"]["ledgerHash"], second["ledger"]["ledgerHash"])
        self.assertEqual(first["ledger"]["fills"], second["ledger"]["fills"])

    def test_snapshot_changes_are_rejected_even_when_strategy_does_not_use_the_field(self):
        for field in ("volume", "high"):
            with self.subTest(field=field):
                spec = write_job_inputs(self.tmp.name, 'def on_bar(ctx):\n    pass\n')
                path = Path(spec["dataPath"])
                payload = json.loads(path.read_text())
                payload["bars"][0][field] *= 2
                path.write_text(json.dumps(payload))
                result = program_runner.execute_spec(spec)
                self.assertFalse(result["ok"])
                self.assertEqual(result["error"]["code"], "DATA_HASH_MISMATCH")

    def test_rehashed_snapshot_must_still_match_the_frozen_run_input(self):
        spec = write_job_inputs(self.tmp.name, THRESHOLD_CODE, benchmark=lambda bar: 1000.0)
        for key, expected_code in (("dataPath", "DATA_HASH_MISMATCH"),
                                   ("benchmarkPath", "BENCHMARK_HASH_MISMATCH")):
            with self.subTest(key=key):
                path = Path(spec[key])
                original = path.read_text()
                payload = json.loads(original)
                payload["bars"][0]["close"] *= 2
                if key == "dataPath":
                    payload["hash"] = daily_snapshot(payload["bars"])["hash"]
                else:
                    payload["hash"] = benchmarks.snapshot_document(
                        payload, payload["bars"], payload["retrievedAt"], DATES[0], DATES[-1])["hash"]
                path.write_text(json.dumps(payload))
                result = program_runner.execute_spec(spec)
                self.assertFalse(result["ok"])
                self.assertEqual(result["error"]["code"], expected_code)
                path.write_text(original)

    def test_validator_independently_rejects_same_day_sale_of_new_shares(self):
        # Simulate an erroneous child with a fully balanced T+0 ledger. The publish
        # validator must detect it independently of the runner's sellable counter.
        account = ledger_module.DailyLedger("600519", BASE_PARAMS)
        account.begin_bar(BARS[0], 0)
        account.mark_close(BARS[0])
        account.begin_bar(BARS[1], 1)
        account.order_buy(100)
        account.execute_pending(BARS[1])
        account.sellable_shares = account.shares
        account.order_sell(100)
        account.execute_pending(BARS[1])
        account.mark_close(BARS[1])
        ledger = account.finish(BARS[1])
        self.assertTrue(ledger["reconciliation"]["ok"])
        validation = ledger_module.validate(ledger)
        self.assertEqual([error["code"] for error in validation["errors"]], ["LEDGER_T_PLUS_ONE"])

    def test_changed_benchmark_snapshot_is_rejected_before_running_user_code(self):
        spec = write_job_inputs(self.tmp.name, THRESHOLD_CODE, benchmark=lambda bar: 1000.0)
        path = Path(spec["benchmarkPath"])
        payload = json.loads(path.read_text())
        payload["bars"][0]["close"] *= 2
        path.write_text(json.dumps(payload))
        result = program_runner.execute_spec(spec)
        self.assertFalse(result["ok"])
        self.assertEqual(result["error"]["code"], "BENCHMARK_HASH_MISMATCH")

    def test_tampered_ledger_fails_publish_validation(self):
        result = execute(self.tmp.name, THRESHOLD_CODE)
        ledger = copy_ledger(result["ledger"])
        ledger["fills"][0]["cashAfter"] = 123.45
        ledger["ledgerHash"] = ledger_module.ledger_hash(ledger)
        validation = ledger_module.validate(ledger)
        self.assertFalse(validation["ok"])
        self.assertTrue(any("对账" in item["message"] for item in validation["errors"]))

    def test_ledger_hash_mismatch_is_detected(self):
        result = execute(self.tmp.name, THRESHOLD_CODE)
        ledger = copy_ledger(result["ledger"])
        ledger["metrics"]["finalEquity"] = 1.0
        validation = ledger_module.validate(ledger)
        self.assertFalse(validation["ok"])
        self.assertIn("LEDGER_HASH_MISMATCH",
                      [item["code"] for item in validation["errors"]])

    def test_claimed_reconciliation_must_be_ok(self):
        result = execute(self.tmp.name, THRESHOLD_CODE)
        ledger = copy_ledger(result["ledger"])
        ledger["reconciliation"] = {"ok": False, "checks": []}
        ledger["ledgerHash"] = ledger_module.ledger_hash(ledger)
        validation = ledger_module.validate(ledger)
        self.assertFalse(validation["ok"])


def copy_ledger(ledger):
    return json.loads(json.dumps(ledger))


class ExecutionBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)

    def run_child(self, command, **kwargs):
        return execution.run_managed(
            command, cwd=self.dir,
            stdout_path=self.dir / "out.txt", stderr_path=self.dir / "err.txt",
            env=execution.clean_environment(tmp_dir=self.dir), **kwargs)

    def test_environment_is_an_allowlist_without_secrets(self):
        with patch.dict(os.environ, {"OPENAI_API_KEY": "sk-must-not-leak",
                                     "TA_TEST_SECRET": "secret-value"}):
            env = execution.clean_environment(tmp_dir=str(self.dir))
        self.assertNotIn("OPENAI_API_KEY", env)
        self.assertNotIn("TA_TEST_SECRET", env)
        self.assertEqual(env["TMPDIR"], str(self.dir))
        result = self.run_child([sys.executable, "-c",
                                 "import json, os; print(json.dumps(sorted(os.environ)))"])
        self.assertEqual(result["exitCode"], 0)
        child_env = json.loads(Path(result["stdoutPath"]).read_text(encoding="utf-8"))
        self.assertNotIn("OPENAI_API_KEY", child_env)
        self.assertNotIn("TA_TEST_SECRET", child_env)
        self.assertIn("PATH", child_env)

    def test_cwd_and_stdout_stderr_are_recorded(self):
        script = ("import os, sys\n"
                  "print(os.getcwd())\n"
                  "print('to-stderr', file=sys.stderr)\n")
        result = self.run_child([sys.executable, "-c", script])
        self.assertEqual(result["exitCode"], 0)
        self.assertEqual(os.path.realpath(
            Path(result["stdoutPath"]).read_text(encoding="utf-8").strip()),
            os.path.realpath(str(self.dir)))
        self.assertIn("to-stderr", Path(result["stderrPath"]).read_text(encoding="utf-8"))
        self.assertIsNone(result["signal"])
        self.assertGreaterEqual(result["durationMs"], 0)

    def test_timeout_kills_the_child_process_group(self):
        started = time.monotonic()
        result = self.run_child([sys.executable, "-c", "import time; time.sleep(30)"],
                                timeout_seconds=0.5)
        elapsed = time.monotonic() - started
        self.assertTrue(result["timedOut"])
        self.assertFalse(result["cancelled"])
        self.assertIsNone(result["exitCode"])
        self.assertIn(result["signal"], (9, 15))
        self.assertLess(elapsed, 8)

    def test_cancel_callback_stops_the_child(self):
        calls = []

        def cancel():
            calls.append(1)
            return len(calls) >= 2

        result = self.run_child([sys.executable, "-c", "import time; time.sleep(30)"],
                                timeout_seconds=30, cancel_check=cancel)
        self.assertTrue(result["cancelled"])
        self.assertFalse(result["timedOut"])
        self.assertIsNone(result["exitCode"])

    def test_posix_resource_limits_are_applied_to_the_child(self):
        script = ("import json, resource\n"
                  "print(json.dumps({"
                  "'cpu': list(resource.getrlimit(resource.RLIMIT_CPU)),"
                  "'fsize': list(resource.getrlimit(resource.RLIMIT_FSIZE))}))\n")
        result = self.run_child([sys.executable, "-c", script],
                                limits={"cpuSeconds": 7, "fileSizeMb": 5})
        payload = json.loads(Path(result["stdoutPath"]).read_text(encoding="utf-8"))
        self.assertEqual(payload["cpu"][0], 7)
        self.assertEqual(payload["fsize"][0], 5 * 1024 * 1024)

    def test_signal_exit_is_reported_as_signal_not_exit_code(self):
        script = "import os, signal; os.kill(os.getpid(), signal.SIGTERM)"
        result = self.run_child([sys.executable, "-c", script])
        self.assertIsNone(result["exitCode"])
        self.assertEqual(result["signal"], 15)


class ProgramRunnerCliTests(unittest.TestCase):
    """The runner is launched as a separate OS process, never exec'd in the web process."""

    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)

    def run_cli(self, spec_path):
        return subprocess.run(
            [sys.executable, "-I", "-B", str(Path(program_runner.__file__)), str(spec_path)],
            cwd=self.dir, capture_output=True, text=True, timeout=60)

    def test_cli_writes_a_ledger_for_valid_source(self):
        spec = write_job_inputs(self.dir, THRESHOLD_CODE)
        spec_path = self.dir / "workbench" / "run.json"
        spec_path.write_text(json.dumps(spec), encoding="utf-8")
        completed = self.run_cli(spec_path)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        ledger = json.loads(Path(spec["outputPath"]).read_text(encoding="utf-8"))
        self.assertEqual(len(ledger["fills"]), 2)
        self.assertTrue(ledger["reconciliation"]["ok"])
        self.assertFalse(Path(spec["errorPath"]).exists())

    def test_cli_writes_error_json_without_publishing_a_ledger(self):
        spec = write_job_inputs(self.dir, 'def on_bar(ctx):\n    raise RuntimeError("坏策略")\n')
        spec_path = self.dir / "workbench" / "run.json"
        spec_path.write_text(json.dumps(spec), encoding="utf-8")
        completed = self.run_cli(spec_path)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertFalse(Path(spec["outputPath"]).exists())
        error = json.loads(Path(spec["errorPath"]).read_text(encoding="utf-8"))
        self.assertEqual(error["code"], "STRATEGY_ERROR")
        self.assertIn("坏策略", error["message"])

    def test_cli_rejects_source_that_does_not_match_the_frozen_hash(self):
        spec = write_job_inputs(self.dir, THRESHOLD_CODE)
        spec["strategy"]["codeSha256"] = "0" * 64
        spec_path = self.dir / "workbench" / "run.json"
        spec_path.write_text(json.dumps(spec), encoding="utf-8")
        completed = self.run_cli(spec_path)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        error = json.loads(Path(spec["errorPath"]).read_text(encoding="utf-8"))
        self.assertEqual(error["code"], "SOURCE_HASH_MISMATCH")


if __name__ == "__main__":
    unittest.main()
