"""沪深300 index benchmark: mapping, frozen snapshots and paging reuse."""

import datetime as dt
import unittest
from unittest.mock import patch

from backend.data import benchmarks


def weekdays(start, end):
    day, bars = dt.date.fromisoformat(start), []
    while day <= dt.date.fromisoformat(end):
        if day.weekday() < 5:
            bars.append({"date": day.isoformat(), "open": 100.0, "close": 100.0 + len(bars),
                         "high": 101.0, "low": 99.0, "volume": 1000.0})
        day += dt.timedelta(days=1)
    return bars


BARS = weekdays("2019-04-01", "2020-12-31")


class RegistryTests(unittest.TestCase):
    def test_only_the_live_checked_csi300_is_selectable(self):
        options = benchmarks.options()
        self.assertEqual([item["id"] for item in options], ["csi300"])
        self.assertEqual(options[0]["name"], "沪深300")
        self.assertIn("价格指数", options[0]["adjustment"])
        option = benchmarks.get("csi300")
        self.assertEqual(option["symbol"], "sh000300")

    def test_unknown_benchmark_fails_closed(self):
        for value in ("csi500", "", None, 300):
            with self.subTest(value=value), self.assertRaises(benchmarks.BenchmarkError) as caught:
                benchmarks.get(value)
            self.assertIn(caught.exception.code, ("INVALID_INPUT", "UNSUPPORTED_BENCHMARK"))

    def test_snapshot_is_a_deterministic_close_series(self):
        option = benchmarks.get("csi300")
        bars = [{"date": "2024-01-02", "open": 1, "close": 3400.1, "high": 2, "low": 1, "volume": 3},
                {"date": "2024-01-03", "open": 1, "close": 3410.2, "high": 2, "low": 1, "volume": 3}]
        first = benchmarks.snapshot_document(option, bars, "2024-01-04T00:00:00+00:00",
                                             "2024-01-02", "2024-01-03")
        second = benchmarks.snapshot_document(option, bars, "2024-01-04T00:00:00+00:00",
                                              "2024-01-02", "2024-01-03")
        self.assertEqual(first, second)
        self.assertEqual(first["type"], "index")
        self.assertEqual(first["fields"], ["date", "close"])
        self.assertEqual(first["requested"], {"start": "2024-01-02", "end": "2024-01-03"})
        self.assertEqual(first["returned"], {"first": "2024-01-02", "last": "2024-01-03"})
        self.assertEqual(first["asOf"], "2024-01-03")
        self.assertEqual(first["bars"], [{"date": "2024-01-02", "close": 3400.1},
                                         {"date": "2024-01-03", "close": 3410.2}])
        self.assertEqual(len(first["hash"]), 64)


class FetchTests(unittest.TestCase):
    def test_fetch_pages_backwards_and_uses_the_explicit_index_symbol(self):
        calls = []

        def window(code, start, end, timeout=None, symbol=None, qfq=True):
            calls.append({"code": code, "symbol": symbol, "qfq": qfq, "start": start, "end": end})
            rows = [bar for bar in BARS if bar["date"] <= end]
            return rows[-640:]

        with patch("backend.backtest.jobs._fetch_window", side_effect=window):
            bars = benchmarks.fetch_daily("csi300", "2020-06-01", "2020-12-31")
        self.assertEqual(bars[-1]["date"], "2020-12-31")
        self.assertLessEqual(bars[0]["date"], "2020-06-01")
        self.assertTrue(all(call["symbol"] == "sh000300" and call["qfq"] is False for call in calls))

    def test_fetch_refuses_a_truncated_range_instead_of_shortening_it(self):
        def window(code, start, end, timeout=None, symbol=None, qfq=True):
            return [bar for bar in BARS if "2020-10-01" <= bar["date"] <= end][-640:]

        with patch("backend.backtest.jobs._fetch_window", side_effect=window):
            with self.assertRaises(benchmarks.BenchmarkError) as caught:
                benchmarks.fetch_daily("csi300", "2020-01-02", "2020-12-31")
        self.assertEqual(caught.exception.code, "DATA_INSUFFICIENT")
        self.assertIn("最早只能回溯", caught.exception.message)

    def test_fetch_fails_when_the_source_has_no_rows(self):
        with patch("backend.backtest.jobs._fetch_window", return_value=[]):
            with self.assertRaises(benchmarks.BenchmarkError) as caught:
                benchmarks.fetch_daily("csi300", "2020-01-02", "2020-12-31")
        self.assertEqual(caught.exception.code, "DATA_UNAVAILABLE")


if __name__ == "__main__":
    unittest.main()
