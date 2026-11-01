"""Deterministic MA engine: hand-checkable trades, no lookahead, stable hashes."""

import unittest

from backend.backtest import engine

DATES = ["2024-01-%02d" % day for day in range(1, 11)]


def bars_with(closes, opens=None):
    bars = []
    for index, close in enumerate(closes):
        open_price = closes[index - 1] if opens is None and index else (opens[index] if opens else close)
        bars.append({"date": DATES[index], "open": round(open_price, 4), "close": close,
                     "high": max(open_price, close) + 0.5, "low": min(open_price, close) - 0.5,
                     "volume": 10000.0})
    return bars


def params(**overrides):
    base = {"code": "600519", "start": DATES[0], "end": DATES[-1], "fast": 2, "slow": 4,
            "capital": 10000, "commissionBps": 0, "stampDutyBps": 0, "slippageBps": 0}
    base.update(overrides)
    return engine.normalize_params(base)


class EngineTests(unittest.TestCase):
    def test_trade_executes_at_next_open_with_round_lots(self):
        # Flat 10s, then a rise: the cross confirms on 2024-01-05 (close 11) and buys
        # at the 01-06 open (12) with 10,000 CNY -> 800 shares (8 lots), 400 left.
        closes = [10, 10, 10, 10, 11, 11, 11, 11, 11, 11]
        opens = [10, 10, 10, 10, 10, 12, 12, 12, 12, 12]
        result = engine.run(bars_with(closes, opens), params())
        self.assertEqual(len(result["trades"]), 0, "no exit yet, but the position must exist")
        self.assertIsNotNone(result["openPosition"])
        self.assertEqual(result["openPosition"]["shares"], 800)
        self.assertEqual(result["openPosition"]["entryDate"], "2024-01-06")
        self.assertAlmostEqual(result["openPosition"]["entryPrice"], 12.0)
        last = result["equity"][-1]
        # 10,000 - 800*12 - 5 (minimum commission) left in cash, marked at the 11 close.
        self.assertAlmostEqual(last["equity"], 395 + 800 * 11)

    def test_fees_and_stamp_duty_match_the_documented_formula(self):
        closes = [10, 10, 10, 10, 11, 11, 9, 8, 8, 8]
        opens = [10, 10, 10, 10, 10, 12, 8, 8, 8, 8]
        result = engine.run(bars_with(closes, opens),
                            params(commissionBps=10, stampDutyBps=10, slippageBps=0))
        # buy: 800 * 12 = 9600, commission 9.6 -> 9609.6; sell at 8: 6400, commission 6.4, stamp 6.4
        buy_cost = 800 * 12 + 9.6
        sell_net = 800 * 8 - (6.4 + 6.4)
        self.assertEqual(len(result["trades"]), 1)
        trade = result["trades"][0]
        self.assertEqual(trade["shares"], 800)
        self.assertAlmostEqual(trade["pnl"], sell_net - buy_cost, places=4)
        self.assertAlmostEqual(result["metrics"]["finalEquity"], 10000 - buy_cost + sell_net, places=4)

    def test_minimum_commission_is_five_yuan_per_side(self):
        closes = [10, 10, 10, 10, 11, 11, 11, 11, 11, 11]
        opens = [10, 10, 10, 10, 10, 10, 10, 10, 10, 10]
        result = engine.run(bars_with(closes, opens), params())
        # 1,000 shares at 10 -> gross 10,000 equals the capital; the 5 CNY minimum
        # commission means at most 900 shares fit.
        self.assertEqual(result["openPosition"]["shares"], 900)

    def test_signal_uses_only_data_available_before_the_trade(self):
        # The series keeps rising after the entry so the position stays open.
        closes = [10, 10, 10, 10, 11, 11, 12, 13, 14, 15]
        opens = [10, 10, 10, 10, 10, 12, 12, 13, 14, 15]
        def entry_of(result):
            if result["trades"]:
                trade = result["trades"][0]
                return (trade["entryDate"], trade["entryPrice"], trade["shares"])
            position = result["openPosition"]
            return (position["entryDate"], position["entryPrice"], position["shares"])

        base = engine.run(bars_with(closes, opens), params())
        changed = list(closes)
        changed[5] = 99  # execution-day close, which is only known after the open trade
        after = engine.run(bars_with(changed, opens), params())
        # The changed close can create a later exit, but never the entry itself.
        self.assertEqual(entry_of(after), entry_of(base))

    def test_same_inputs_hash_identically_and_fee_changes_change_the_hash(self):
        bars = bars_with([10, 10, 10, 10, 11, 12, 13, 12, 11, 10], [10, 10, 10, 10, 10, 11, 13, 12, 11, 10])
        first = engine.run(bars, params(), data_hash="d", request_digest="r")
        second = engine.run(bars, params(), data_hash="d", request_digest="r")
        other = engine.run(bars, params(commissionBps=9), data_hash="d", request_digest="r")
        self.assertEqual(first["resultHash"], second["resultHash"])
        self.assertNotEqual(first["resultHash"], other["resultHash"])
        self.assertEqual(first["input"], {"dataHash": "d", "requestDigest": "r", "engine": "ma_cross_v1"})

    def test_no_index_keeps_the_legacy_result_hash_and_schema(self):
        bars = bars_with([10, 10, 10, 10, 11, 12, 13, 12, 11, 10],
                         [10, 10, 10, 10, 10, 11, 13, 12, 11, 10])
        result = engine.run(bars, params(), data_hash="d", request_digest="r")
        self.assertEqual(result["resultHash"],
                         "b10f3329a06f836acce3b98bd972d8c6cc49aec10da4157c13c1b516412935a5")
        self.assertNotIn("index", result)
        self.assertNotIn("indexReturn", result["metrics"])
        self.assertEqual(set(result["metrics"]), {
            "startEquity", "finalEquity", "totalReturn", "annualizedReturn", "maxDrawdown",
            "sharpe", "tradeCount", "winRate", "benchmarkReturn", "exposureDays", "tradingDays"})

    def test_index_comparison_adds_a_third_curve_and_percentage_point_difference(self):
        bars = bars_with([10, 10, 10, 10, 11, 12, 13, 12, 11, 10],
                         [10, 10, 10, 10, 10, 11, 13, 12, 11, 10])
        index_bars = [{"date": date, "close": 100 + position * 10}
                      for position, date in enumerate(DATES)]
        benchmark = {"id": "csi300", "name": "沪深300", "symbol": "sh000300",
                     "adjustment": "价格指数（不复权）", "source": "腾讯财经",
                     "sourceUrl": "https://gu.qq.com/", "asOf": DATES[-1],
                     "retrievedAt": "2024-01-11T00:00:00+00:00", "hash": "index-hash",
                     "bars": index_bars}
        result = engine.run(bars, params(benchmark="csi300"), data_hash="d",
                            request_digest="r", benchmark=benchmark)
        self.assertEqual(result["metrics"]["indexReturn"], 0.9)
        self.assertEqual(result["metrics"]["returnDifferencePct"], -99.1)
        self.assertEqual(result["metrics"]["benchmarkReturn"], 0.0)
        self.assertEqual(result["equity"][0]["index"], 10000.0)
        self.assertEqual(result["equity"][-1]["index"], 19000.0)
        self.assertAlmostEqual(result["equity"][-1]["index"] / 10000 - 1, 0.9)
        self.assertEqual(result["index"]["name"], "沪深300")
        self.assertEqual(result["comparison"], {"start": DATES[0], "end": DATES[-1], "tradingDays": 10})
        self.assertEqual(result["input"]["benchmarkHash"], "index-hash")
        self.assertIn("百分点", result["limits"][-1])
        self.assertNotIn("index", engine.run(bars, params(), data_hash="d", request_digest="r"))

    def test_missing_common_index_day_fails_instead_of_shortening_the_range(self):
        bars = bars_with([10, 10, 10, 10, 11, 11, 11, 11, 11, 11])
        benchmark = {"id": "csi300", "name": "沪深300", "bars": [
            {"date": date, "close": 100.0} for date in DATES if date != DATES[4]]}
        with self.assertRaises(engine.BacktestInputError) as caught:
            engine.run(bars, params(benchmark="csi300"), benchmark=benchmark)
        self.assertEqual(caught.exception.code, "DATA_INSUFFICIENT")
        self.assertIn("缺少 1 个共同交易日", caught.exception.message)

    def test_unknown_benchmark_and_missing_snapshot_fail_closed(self):
        with self.assertRaises(engine.BacktestInputError) as caught:
            params(benchmark="csi500")
        self.assertEqual(caught.exception.code, "UNSUPPORTED_BENCHMARK")
        with self.assertRaises(engine.BacktestInputError) as caught:
            engine.run(bars_with([10, 11, 12, 13, 14]), params(benchmark="csi300"))
        self.assertEqual(caught.exception.code, "DATA_INSUFFICIENT")

    def test_capital_below_one_lot_explains_why_nothing_traded(self):
        bars = bars_with([10, 10, 10, 10, 11, 11, 11, 11, 11, 11], [10, 10, 10, 10, 10, 200, 200, 200, 200, 200])
        result = engine.run(bars, params(capital=10000))
        self.assertEqual(result["trades"], [])
        self.assertTrue(any("不足一手" in note for note in result["notes"]))

    def test_insufficient_history_is_rejected(self):
        with self.assertRaises(engine.BacktestInputError) as caught:
            engine.run(bars_with([10, 11, 12]), params(slow=5))
        self.assertEqual(caught.exception.code, "DATA_INSUFFICIENT")

    def test_schema_rejects_out_of_range_and_inverted_parameters(self):
        for override, code in (
                ({"code": "60051"}, "INVALID_INPUT"),
                ({"start": "2024-02-01", "end": "2024-01-01"}, "INVALID_INPUT"),
                ({"fast": 20, "slow": 5}, "INVALID_INPUT"),
                ({"capital": 100}, "INVALID_INPUT"),
                ({"commissionBps": -1}, "INVALID_INPUT")):
            with self.subTest(override=override):
                with self.assertRaises(engine.BacktestInputError) as caught:
                    params(**override)
                self.assertEqual(caught.exception.code, code)

    def test_normalised_params_are_the_closed_schema(self):
        normalized = params()
        self.assertEqual(set(normalized), {"strategy", "code", "start", "end", "fast", "slow",
                                           "capital", "commissionBps", "stampDutyBps", "slippageBps"})

    def test_fields_outside_the_data_contract_are_rejected(self):
        for payload, code in (
                ({"clientRequestId": "x", "pe": 20}, "UNSUPPORTED_FIELD"),
                ({"clientRequestId": "x", "turnover": 0.01}, "UNSUPPORTED_FIELD"),
                ({"clientRequestId": "x", "fields": ["pe", "pb"]}, "UNSUPPORTED_FIELD"),
                ({"clientRequestId": "x", "strategy": "rsi_cross"}, "UNSUPPORTED_STRATEGY")):
            with self.subTest(payload=payload):
                base = {"code": "600519", "start": DATES[0], "end": DATES[-1], "fast": 2, "slow": 4,
                        "capital": 10000, "commissionBps": 0, "stampDutyBps": 0, "slippageBps": 0}
                with self.assertRaises(engine.BacktestInputError) as caught:
                    engine.normalize_params(dict(base, **payload))
                self.assertEqual(caught.exception.code, code)

    def test_data_contract_lists_only_real_snapshot_fields(self):
        contract = engine.data_contract()
        self.assertEqual([field["name"] for field in contract["fields"]],
                         ["date", "open", "high", "low", "close", "volume"])
        self.assertTrue(all(field.get("unit") for field in contract["fields"]))
        self.assertEqual(contract["strategy"]["fields"], ["date", "open", "close"])
        categories = [item["category"] for item in contract["excluded"]]
        for expected in ("估值与财务", "股本与市值", "换手率 / 成交额", "行业与板块"):
            self.assertIn(expected, categories)


if __name__ == "__main__":
    unittest.main()
