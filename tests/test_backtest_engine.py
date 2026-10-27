"""Deterministic MA engine: hand-checkable trades, no lookahead, stable hashes."""

import unittest

import backtest_engine as engine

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
