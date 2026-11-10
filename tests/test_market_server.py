import datetime as dt
import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import patch

from backend import server
from backend.data import market_detail


def sample(code, market, price):
    return {"f12": code, "f13": market, "f14": code,
            "f2": price, "f3": 1.0, "f4": 0.1, "f5": 100,
            "f6": 10000, "f18": 10.0}


def intraday_payload():
    """Shape copied from a real Tencent minute/query response (measured 2026-11-05)."""
    return {"code": 0, "msg": "", "data": {"sh600519": {
        "data": {"date": "20261105", "data": [
            "0930 1446.70 401 58012670.40",
            "0931 1454.56 2249 327130853.72",
            "1130 1450.00 2500 362500000.00",
            "1205 1450.00 2500 362500000.00",  # lunch break, not a bar
            "1300 1451.00 2600 377010000.00",
            "1500 1452.00 2700 392040000.00",
            "1528 1452.00 2700 392040000.00",  # post-close duplicate, not a bar
        ]},
        "qt": {"sh600519": ["1", "贵州茅台", "600519", "1452.00", "1446.44",
                            "1446.70", "46712", "25014", "21698"]},
    }}}


def beijing_intraday_payload():
    """Beijing names answer with three fields (no cumulative amount), measured live."""
    return {"code": 0, "data": {"bj920992": {
        "data": {"date": "20261105", "data": [
            "0930 10.56 0", "0931 10.59 100", "1500 10.79 11369"]},
        "qt": {"bj920992": ["62", "中科美菱", "920992", "10.79", "10.56", "10.59"]},
    }}}


def mkline_payload(frequency=5):
    key = "m%d" % frequency
    return {"code": 0, "data": {"sh600519": {
        "qt": {}, "prec": "1446.44",
        key: [["202611050935", "1449.37", "1452.00", "1451.50", "1448.97", "2242.00", {}, "1.79"],
              ["202611050940", "1452.00", "1451.00", "1453.00", "1450.00", "1000.00", {}, "0.50"]],
    }}}


def eastmoney_mkline_payload():
    return {"rc": 0, "data": {"code": "600519", "klines": [
        "2026-11-05 14:55,1450.00,1451.00,1451.50,1449.50,300,435150000.00,0.14,0.07,1.00,0.01",
        "2026-11-05 15:00,1451.00,1452.00,1452.00,1451.00,1709,248146800.00,0.07,0.07,1.00,0.01",
    ]}}


def eastmoney_quote_payload():
    return {"rc": 0, "rt": 4, "data": {
        "f43": 1452.0, "f44": 1466.0, "f45": 1430.0, "f46": 1446.7,
        "f47": 46712, "f48": 6752970915.0, "f57": "600519", "f58": "贵州茅台",
        "f49": 25014, "f50": 0.72, "f51": 1591.08, "f52": 1301.8,
        "f59": 2, "f60": 1446.44, "f71": 1445.65,
        "f80": '[{"b":202611050930,"e":202611051130},{"b":202611051300,"e":202611051500}]',
        "f84": 1250081601.0, "f85": 1250081601.0, "f86": 1793866301,
        "f92": 216.9496298, "f116": 1815118484652.0, "f117": 1815118484652.0,
        "f162": 21.12, "f163": 22.05, "f164": 22.09, "f167": 6.69, "f168": 0.37,
        "f169": 5.56, "f170": 0.38, "f171": 2.49, "f173": 24.47,
    }}


def tencent_quote_text(bids=None, asks=None, quote_time="20261105161441"):
    """GBK text layout of qt.gtimg.cn (indices measured against live responses)."""
    bids = bids or [("1451.50", "1"), ("1451.00", "9"), ("1450.57", "2"),
                    ("1450.50", "1"), ("1450.13", "1")]
    asks = asks or [("1452.00", "15"), ("1452.03", "1"), ("1452.38", "1"),
                    ("1452.49", "2"), ("1452.66", "3")]
    fields = ["1", "贵州茅台", "600519", "1452.00", "1446.44", "1446.70",
              "46712", "25014", "21698"]
    for price, volume in bids:
        fields += [price, volume]
    for price, volume in asks:
        fields += [price, volume]
    fields += ["", quote_time] + [""] * 40
    return 'v_sh600519="%s";' % "~".join(fields)


class MarketServerTests(unittest.TestCase):
    def test_normalizes_shenzhen_shanghai_beijing_without_inventing_prices(self):
        self.assertEqual(server.normalize_stock(sample("600519", 1, 1254))["exchange"], "上海")
        self.assertEqual(server.normalize_stock(sample("000001", 0, 11))["exchange"], "深圳")
        self.assertEqual(server.normalize_stock(sample("920992", 0, 13))["exchange"], "北京")
        self.assertIsNone(server.normalize_stock(sample("920992", 0, "-"))["price"])
        self.assertIsNone(server.normalize_stock(sample("810014", 0, 1)))

    def test_requires_complete_unique_tencent_pages(self):
        rows = [{"code": "sh600519", "name": "贵州茅台", "zxj": "1254"},
                {"code": "sz000001", "name": "平安银行", "zxj": "11"},
                {"code": "bj920992", "name": "中科美菱", "zxj": "-"}]
        with patch.object(server, "TENCENT_PAGE_SIZE", 2), patch.object(server, "fetch_tencent_indices", return_value=[]):
            pages = {0: (3, rows[:2]), 1: (3, rows[2:])}
            with patch.object(server, "tencent_list_page", side_effect=lambda page: pages[page]):
                data = server.fetch_tencent_universe()
            self.assertEqual(data["recognizedStocks"], 3)
            self.assertEqual(data["quotedStocks"], 2)
            self.assertEqual(data["unquotedStocks"], 1)
            self.assertTrue(data["completePages"])
            self.assertEqual(data["missingEntries"], 0)

            # Losing a whole page is real data loss, not price-ordering drift.
            pages[1] = (3, [])
            with patch.object(server, "tencent_list_page", side_effect=lambda page: pages[page]):
                with self.assertRaises(server.DataUnavailable):
                    server.fetch_tencent_universe()

    def test_tencent_price_order_drift_is_deduplicated_not_rejected(self):
        # The rank endpoint sorts by price, so entries drift across page boundaries
        # mid-fetch. One duplicate must not throw away the whole snapshot.
        rows = [{"code": "sh600519", "name": "贵州茅台", "zxj": "1254"},
                {"code": "sz000001", "name": "平安银行", "zxj": "11"},
                {"code": "bj920992", "name": "中科美菱", "zxj": "-"}]
        with patch.object(server, "TENCENT_PAGE_SIZE", 2), patch.object(server, "fetch_tencent_indices", return_value=[]):
            # The last page repeats the second row and misses the third.
            pages = {0: (3, rows[:2]), 1: (3, [rows[1]])}
            with patch.object(server, "tencent_list_page", side_effect=lambda page: pages[page]):
                data = server.fetch_tencent_universe()
            self.assertEqual(data["recognizedStocks"], 2)
            self.assertFalse(data["completePages"])
            self.assertEqual(data["missingEntries"], 1)
            self.assertEqual(data["reportedEntries"], 3)

    def test_kline_uses_ohlcv_and_rejects_invalid_code(self):
        payload = {"data": {"sh600519": {"day": [["2026-10-08", "10", "11", "12", "9", "100"]]}}}
        with patch.object(server, "request_json", return_value=payload):
            bars = server.fetch_kline("600519", "day")["bars"]
        self.assertEqual(bars, [{"d": "2026-10-08", "label": "10-08", "o": 10.0,
                                 "h": 12.0, "l": 9.0, "c": 11.0, "v": 100.0}])
        with self.assertRaises(ValueError):
            server.fetch_kline("../../secret", "day")

    def test_market_wide_questions_get_index_and_breadth(self):
        # Asking about "the market" names no stock, so a stock-only lookup would
        # return nothing and the model would have to refuse to describe the day.
        snapshot = {
            "retrievedAt": "2026-10-26T05:00:00+00:00",
            "indices": [{"name": "上证指数", "value": 3692.08, "pct": 0.04, "change": 1.6}],
            "summary": {"up": 2119, "flat": 174, "down": 3283, "amount": 1.414657e12},
            "quotedStocks": 5576, "stocks": [],
        }
        with patch.object(server.CACHE, "get_snapshot", return_value=snapshot):
            block, record = server.market_quote_block("今天A股市场整体表现怎么样？")
        self.assertIsNotNone(block)
        self.assertIn("上证指数", block["text"])
        self.assertIn("上涨 2119 家", block["text"])
        self.assertEqual(record["scope"], "market")

        # A question about one stock must not be treated as a market overview.
        with patch.object(server.CACHE, "get_snapshot", return_value=snapshot):
            block, record = server.market_quote_block("贵州茅台现在什么价？")
        self.assertIsNone(block)
        self.assertIsNone(record)

    def test_beijing_history_uses_share_to_hand_conversion_and_current_bar(self):
        sina = {"result": {"status": {"code": 0}, "data": [
            {"day": "2026-10-07", "open": "10", "high": "12", "low": "9",
             "close": "11", "volume": "2500"}]}}
        current = {"bars": [{"d": "2026-10-08", "label": "10-08", "o": 11,
                             "h": 13, "l": 10, "c": 12, "v": 30}]}
        with patch.object(server, "request_json", return_value=sina), \
             patch.object(server, "fetch_tencent_kline", return_value=current):
            result = server.fetch_sina_kline("920992", "day")
        self.assertEqual(len(result["bars"]), 2)
        self.assertEqual(result["bars"][0]["v"], 25)
        self.assertEqual(result["bars"][-1]["d"], "2026-10-08")


class MarketDetailAdapterTests(unittest.TestCase):
    def test_intraday_parses_true_average_and_minute_volume(self):
        with patch.object(market_detail, "request_json", return_value=intraday_payload()):
            data = market_detail.fetch_intraday("600519")
        self.assertEqual(data["date"], "2026-11-05")
        self.assertEqual(data["prevClose"], 1446.44)
        self.assertEqual(data["frequency"], "分时")
        self.assertEqual(data["volumeUnit"], "手")
        self.assertIn("不复权", data["adjustment"])
        self.assertTrue(data["hasAverage"])
        # Continuous sessions only: the source's 1205 and 1528 rows are dropped.
        self.assertEqual([bar["t"] for bar in data["bars"]],
                         ["09:30", "09:31", "11:30", "13:00", "15:00"])
        first = data["bars"][0]
        self.assertEqual(first["p"], 1446.70)
        self.assertEqual(first["v"], 401.0)
        self.assertAlmostEqual(first["avg"], 58012670.40 / (401 * 100), places=4)
        second = data["bars"][1]
        self.assertEqual(second["v"], 1848.0)  # cumulative difference, 手
        self.assertAlmostEqual(second["avg"], 327130853.72 / (2249 * 100), places=4)
        self.assertEqual(second["d"], "2026-11-05 09:31")

    def test_intraday_beijing_without_amount_reports_no_average(self):
        with patch.object(market_detail, "request_json", return_value=beijing_intraday_payload()):
            data = market_detail.fetch_intraday("920992")
        self.assertFalse(data["hasAverage"])
        self.assertEqual([bar["avg"] for bar in data["bars"]], [None, None, None])
        self.assertEqual([bar["v"] for bar in data["bars"]], [0.0, 100.0, 11269.0])
        self.assertEqual(data["prevClose"], 10.56)

    def test_intraday_rejects_invalid_code(self):
        with self.assertRaises(ValueError):
            market_detail.fetch_intraday("../../etc/passwd")

    def test_minute_kline_uses_tencent_ohlcv_and_adds_frequency(self):
        with patch.object(market_detail, "request_json", return_value=mkline_payload(5)) as request:
            data = market_detail.fetch_minute_kline("600519", 5)
        self.assertEqual(request.call_args.args[1]["param"], "sh600519,m5,,320")
        self.assertEqual(data["frequency"], "5分钟")
        self.assertEqual(data["period"], "minute")
        self.assertEqual(data["bars"][0], {"d": "2026-11-05 09:35", "label": "11-05 09:35",
                                           "o": 1449.37, "h": 1451.50, "l": 1448.97,
                                           "c": 1452.00, "v": 2242.00})

    def test_minute_kline_falls_back_to_eastmoney(self):
        def payload_for(url, params, attempts=2):
            if url == market_detail.TENCENT_MINUTE_KLINE_URL:
                raise market_detail.DataUnavailable("腾讯不可用")
            return eastmoney_mkline_payload()

        with patch.object(market_detail, "request_json", side_effect=payload_for):
            data = market_detail.fetch_minute_kline("920992", 15)
        self.assertEqual(data["frequency"], "15分钟")
        self.assertIn("东方财富", data["source"])
        self.assertEqual(data["bars"][-1]["d"], "2026-11-05 15:00")
        self.assertEqual(data["bars"][-1]["v"], 1709.0)

    def test_minute_kline_rejects_unknown_frequency(self):
        with self.assertRaises(ValueError):
            market_detail.fetch_minute_kline("600519", 7)

    def test_quote_parses_real_fields_and_five_level_book(self):
        with patch.object(market_detail, "request_json", return_value=eastmoney_quote_payload()), \
             patch.object(market_detail, "request_text", return_value=tencent_quote_text()):
            quote = market_detail.fetch_quote("600519")
        self.assertEqual(quote["code"], "600519")
        self.assertEqual(quote["name"], "贵州茅台")
        self.assertEqual(quote["price"], 1452.0)       # 元
        self.assertEqual(quote["change"], 5.56)
        self.assertEqual(quote["pct"], 0.38)           # 百分数
        self.assertEqual(quote["prev"], 1446.44)
        self.assertEqual(quote["volumeHands"], 46712.0)  # 手
        self.assertEqual(quote["turnover"], 0.37)
        self.assertEqual(quote["amplitude"], 2.49)
        self.assertEqual(quote["mktcap"], 1815118484652.0)  # 元
        self.assertEqual(quote["quoteTime"], "2026-11-05 16:11:41")
        self.assertIn("东方财富", quote["source"])
        self.assertIn("腾讯", quote["source"])
        # Extended "more metrics": raw provider fields with the measured units.
        self.assertEqual(quote["average"], 1445.65)            # 均价, 元
        self.assertEqual(quote["volumeRatio"], 0.72)           # 量比, 倍
        self.assertEqual(quote["limitUp"], 1591.08)            # 涨停价, 元
        self.assertEqual(quote["limitDown"], 1301.8)           # 跌停价, 元
        self.assertEqual(quote["totalShares"], 1250081601.0)   # 总股本, 股
        self.assertEqual(quote["floatShares"], 1250081601.0)   # 流通股本, 股
        self.assertAlmostEqual(quote["bps"], 216.9496298)      # 每股净资产, 元
        self.assertEqual(quote["pe"], quote["peDynamic"])      # legacy PE kept unchanged
        self.assertEqual(quote["peDynamic"], 21.12)            # 市盈率(动), 倍
        self.assertEqual(quote["peStatic"], 22.05)             # 市盈率(静), 倍
        self.assertEqual(quote["peTTM"], 22.09)                # 市盈率(TTM), 倍
        self.assertEqual(quote["roe"], 24.47)                  # ROE, 百分数
        self.assertEqual(quote["outerVolume"], 25014.0)        # 外盘, 手
        # Shares are in 股: price * totalShares must reproduce the total market cap.
        self.assertAlmostEqual(quote["price"] * quote["totalShares"], quote["mktcap"], places=2)
        self.assertGreaterEqual(quote["average"], quote["low"])
        self.assertLessEqual(quote["average"], quote["high"])
        self.assertLessEqual(quote["outerVolume"], quote["volumeHands"])
        book = quote["orderBook"]
        self.assertIsNotNone(book)
        self.assertEqual(book["time"], "2026-11-05 16:14:41")
        self.assertEqual(book["bids"][0], {"price": 1451.5, "volumeHands": 1.0})
        self.assertEqual(book["asks"][0], {"price": 1452.0, "volumeHands": 15.0})
        self.assertEqual(len(book["bids"]), 5)
        self.assertEqual(len(book["asks"]), 5)
        self.assertGreaterEqual(book["bids"][0]["price"], book["bids"][-1]["price"])
        self.assertLessEqual(book["asks"][0]["price"], book["asks"][-1]["price"])
        self.assertNotIn("orderBookNote", quote)

    def test_quote_keeps_real_fields_when_book_source_fails(self):
        with patch.object(market_detail, "request_json", return_value=eastmoney_quote_payload()), \
             patch.object(market_detail, "request_text",
                          side_effect=market_detail.DataUnavailable("五档源不可用")):
            quote = market_detail.fetch_quote("600519")
        self.assertEqual(quote["price"], 1452.0)
        self.assertIsNone(quote["orderBook"])
        self.assertIn("暂不可用", quote["orderBookNote"])

    def test_quote_drops_incoherent_book_instead_of_faking_it(self):
        crossed = tencent_quote_text(bids=[("1453.00", "1")], asks=[("1452.00", "1")])
        with patch.object(market_detail, "request_json", return_value=eastmoney_quote_payload()), \
             patch.object(market_detail, "request_text", return_value=crossed):
            quote = market_detail.fetch_quote("600519")
        self.assertIsNone(quote["orderBook"])
        self.assertIn("五档", quote["orderBookNote"])

    def test_quote_raises_when_snapshot_source_fails(self):
        with patch.object(market_detail, "request_json",
                          side_effect=market_detail.DataUnavailable("东财不可用")):
            with self.assertRaises(market_detail.DataUnavailable):
                market_detail.fetch_quote("600519")
        # The server route layer converts the adapter failure to its own 503 type.
        with patch.object(market_detail, "fetch_quote",
                          side_effect=market_detail.DataUnavailable("东财不可用")):
            with self.assertRaises(server.DataUnavailable):
                server.fetch_quote("600519")

    def test_quote_detects_cents_payload_instead_of_showing_100x_prices(self):
        cents = eastmoney_quote_payload()
        # Raw (no fltt) payload: price/ratio fields are scaled by 10**f59, while
        # volume/amount/shares/BPS/ROE already stay in human units.
        cents["data"].update({"f43": 145200, "f44": 146600, "f45": 143000,
                              "f46": 144670, "f51": 159108, "f52": 130180,
                              "f60": 144644, "f71": 144565, "f50": 72,
                              "f162": 2112, "f163": 2205, "f164": 2209, "f167": 669,
                              "f168": 37, "f169": 556, "f170": 38, "f171": 249})
        with patch.object(market_detail, "request_json", return_value=cents), \
             patch.object(market_detail, "request_text",
                          side_effect=market_detail.DataUnavailable("五档源不可用")):
            quote = market_detail.fetch_quote("600519")
        self.assertEqual(quote["price"], 1452.0)
        self.assertEqual(quote["change"], 5.56)
        self.assertEqual(quote["prev"], 1446.44)
        self.assertEqual(quote["pct"], 0.38)
        self.assertEqual(quote["turnover"], 0.37)
        self.assertEqual(quote["pe"], 21.12)
        self.assertEqual(quote["volumeHands"], 46712.0)  # lots are never rescaled
        self.assertEqual(quote["average"], 1445.65)       # price group is rescaled
        self.assertEqual(quote["volumeRatio"], 0.72)      # ratio group is rescaled
        self.assertEqual(quote["limitUp"], 1591.08)
        self.assertEqual(quote["limitDown"], 1301.8)
        self.assertEqual(quote["peStatic"], 22.05)
        self.assertEqual(quote["peTTM"], 22.09)
        self.assertEqual(quote["totalShares"], 1250081601.0)  # shares stay 股
        self.assertEqual(quote["floatShares"], 1250081601.0)
        self.assertAlmostEqual(quote["bps"], 216.9496298)     # BPS stays 元
        self.assertEqual(quote["roe"], 24.47)                 # ROE stays 百分数
        self.assertEqual(quote["outerVolume"], 25014.0)       # 外盘 stays 手

    def test_quote_extended_metrics_missing_or_placeholder_are_none(self):
        payload = eastmoney_quote_payload()
        for key in ("f49", "f50", "f51", "f52", "f71",
                    "f84", "f85", "f92", "f163", "f164", "f173"):
            payload["data"].pop(key)
        with patch.object(market_detail, "request_json", return_value=payload), \
             patch.object(market_detail, "request_text",
                          side_effect=market_detail.DataUnavailable("五档源不可用")):
            quote = market_detail.fetch_quote("600519")
        for field in ("average", "volumeRatio", "limitUp", "limitDown", "totalShares",
                      "floatShares", "bps", "peStatic", "peTTM", "roe", "outerVolume"):
            self.assertIsNone(quote[field], "%s 缺失时应为 None" % field)
        # The legacy fields that are still provided keep their values.
        self.assertEqual(quote["peDynamic"], 21.12)
        self.assertEqual(quote["pb"], 6.69)
        self.assertEqual(quote["price"], 1452.0)

    def test_quote_extended_metrics_reject_placeholder_zero_or_dash(self):
        payload = eastmoney_quote_payload()
        payload["data"].update({"f49": "-", "f50": "-", "f51": 0, "f52": "-",
                                "f71": "-", "f84": 0, "f85": "-", "f92": "-",
                                "f163": "-", "f164": 0, "f173": "-"})
        with patch.object(market_detail, "request_json", return_value=payload), \
             patch.object(market_detail, "request_text",
                          side_effect=market_detail.DataUnavailable("五档源不可用")):
            quote = market_detail.fetch_quote("600519")
        for field in ("average", "volumeRatio", "limitUp", "limitDown", "totalShares",
                      "floatShares", "bps", "peStatic", "peTTM", "roe", "outerVolume"):
            self.assertIsNone(quote[field], "%s 占位值应为 None" % field)

    def test_quote_status_uses_provider_session_windows(self):
        sessions = '[{"b":202611050930,"e":202611051130},{"b":202611051300,"e":202611051500}]'
        beijing = market_detail.BEIJING
        quote_time = "2026-11-05 16:11:41"
        self.assertEqual(market_detail.quote_status(
            sessions, quote_time, now=dt.datetime(2026, 11, 5, 17, 0, tzinfo=beijing)), "已收盘")
        self.assertEqual(market_detail.quote_status(
            sessions, quote_time, now=dt.datetime(2026, 11, 5, 10, 0, tzinfo=beijing)), "交易中")
        self.assertEqual(market_detail.quote_status(
            sessions, quote_time, now=dt.datetime(2026, 11, 5, 12, 0, tzinfo=beijing)), "午间休市")
        self.assertEqual(market_detail.quote_status(
            sessions, quote_time, now=dt.datetime(2026, 11, 5, 9, 0, tzinfo=beijing)), "未开盘")
        self.assertEqual(market_detail.quote_status(
            sessions, quote_time, now=dt.datetime(2026, 11, 6, 10, 0, tzinfo=beijing)), "休市")


class MarketDetailServerTests(unittest.TestCase):
    def test_disk_snapshot_is_stale_even_when_monotonic_clock_starts_near_zero(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            saved = {"retrievedAt": "2026-11-06T07:31:44+00:00", "stocks": [{"code": "600519"}]}
            (directory / "market_snapshot.json").write_text(json.dumps(saved), encoding="utf-8")
            with patch.object(server, "MARKET_CACHE_DIR", directory), \
                 patch.object(server.time, "monotonic", return_value=0.05), \
                 patch.object(server, "fetch_universe", side_effect=server.DataUnavailable("offline")) as fetch:
                cache = server.Cache()
                result = cache.get_snapshot()
                fetch.assert_called_once()
                self.assertTrue(result["stale"])
                self.assertEqual(result["retrievedAt"], saved["retrievedAt"])
                self.assertEqual(result["refreshError"], "offline")

    def make_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(server, "MARKET_CACHE_DIR", Path(tmp)):
                return server.Cache()

    def test_fetch_kline_routes_minute_frequency_to_adapter(self):
        payload = {"code": "600519", "period": "minute", "frequency": "5分钟", "bars": []}
        with patch.object(market_detail, "fetch_minute_kline", return_value=payload) as adapter:
            self.assertIs(server.fetch_kline("600519", "minute", 5), payload)
            adapter.assert_called_once_with("600519", 5)
            server.fetch_kline("600519", "minute")
            adapter.assert_called_with("600519", 1)

    def test_fetch_kline_rejects_bad_frequencies_without_network(self):
        with patch.object(market_detail, "fetch_minute_kline") as adapter:
            with self.assertRaises(ValueError):
                server.fetch_kline("600519", "minute", 7)
            with self.assertRaises(ValueError):
                server.fetch_kline("600519", "minute", "abc")
            adapter.assert_not_called()
        with self.assertRaises(ValueError):
            server.fetch_kline("600519", "day", 5)

    def test_cache_uses_frequency_in_key_and_ttl(self):
        cache = self.make_cache()
        calls = []

        def fake_fetch(code, period, freq=None):
            calls.append((code, period, freq))
            return {"code": code, "period": period, "frequency": freq, "bars": []}

        with patch.object(server, "fetch_kline", side_effect=fake_fetch):
            unit = cache.get_kline("600519", "minute")
            five = cache.get_kline("600519", "minute", 5)
            self.assertEqual(calls, [("600519", "minute", 1), ("600519", "minute", 5)])
            # Different frequencies are distinct cache entries.
            self.assertEqual(unit["frequency"], 1)
            self.assertEqual(five["frequency"], 5)
            self.assertEqual(cache.get_kline("600519", "minute")["frequency"], 1)
            self.assertEqual(len(calls), 2)
            # Legacy day call still goes through the same path with freq=None.
            cache.get_kline("600519", "day")
            self.assertEqual(calls[-1], ("600519", "day", None))
            # Expired minute entries refetch (TTL is read at call time).
            with patch.object(server, "MINUTE_KLINE_TTL", 0):
                cache.get_kline("600519", "minute")
            self.assertEqual(len(calls), 4)

    def test_cache_ttl_for_intraday_and_quote(self):
        cache = self.make_cache()
        counts = {"intraday": 0, "quote": 0}

        def fake_intraday(code):
            counts["intraday"] += 1
            return {"code": code, "bars": []}

        def fake_quote(code):
            counts["quote"] += 1
            return {"code": code, "price": 1.0}

        with patch.object(server, "fetch_intraday", side_effect=fake_intraday), \
             patch.object(server, "fetch_quote", side_effect=fake_quote):
            cache.get_intraday("600519")
            cache.get_intraday("600519")
            cache.get_quote("600519")
            cache.get_quote("600519")
            self.assertEqual(counts, {"intraday": 1, "quote": 1})
            with patch.object(server, "INTRADAY_TTL", 0), patch.object(server, "DETAIL_QUOTE_TTL", 0):
                cache.get_intraday("600519")
                cache.get_quote("600519")
            self.assertEqual(counts, {"intraday": 2, "quote": 2})

    def test_snapshot_disk_cache_follows_market_cache_override(self):
        with tempfile.TemporaryDirectory() as tmp:
            override = Path(tmp) / "market-cache"
            with patch.object(server, "MARKET_CACHE_DIR", override):
                cache = server.Cache()
                with patch.object(server, "fetch_universe",
                                  return_value={"stocks": [], "retrievedAt": "2026-11-05T00:00:00+00:00"}):
                    snapshot = cache.get_snapshot()
            self.assertFalse(snapshot["stale"])
            saved = override / "market_snapshot.json"
            self.assertTrue(saved.is_file())
            self.assertEqual(json.loads(saved.read_text(encoding="utf-8"))["stocks"], [])

    def test_market_cache_dir_override_is_scoped_and_relative_to_repo(self):
        with patch.dict(os.environ, {"TA_MARKET_CACHE_DIR": ".cache/stock-detail-test"}, clear=False):
            self.assertEqual(server.market_cache_dir(),
                             server.ROOT / ".cache" / "stock-detail-test")
        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(os.environ, {"TA_MARKET_CACHE_DIR": tmp}, clear=False):
                self.assertEqual(server.market_cache_dir(), Path(tmp))
        with patch.dict(os.environ, {"TA_MARKET_CACHE_DIR": ""}, clear=False):
            self.assertEqual(server.market_cache_dir(), server.CACHE_DIR)


class MarketRouteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        class QuietHandler(server.Handler):
            def log_message(self, format, *args):
                pass

        cls.httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = "http://127.0.0.1:%d" % cls.httpd.server_port

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join(timeout=5)

    def request(self, path):
        try:
            with urllib.request.urlopen(self.base + path, timeout=10) as response:
                return response.status, json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8"))

    def test_kline_route_passes_freq_and_keeps_legacy_calls(self):
        payload = {"code": "600519", "period": "minute", "frequency": "5分钟", "bars": []}
        with patch.object(server.CACHE, "get_kline", return_value=payload) as cached:
            status, body = self.request("/api/market/kline?code=600519&period=minute&freq=5")
            self.assertEqual(status, 200)
            self.assertEqual(body["frequency"], "5分钟")
            cached.assert_called_once_with("600519", "minute", "5")
            status, _body = self.request("/api/market/kline?code=600519&period=day")
            self.assertEqual(status, 200)
            cached.assert_called_with("600519", "day", None)

    def test_kline_route_maps_value_error_to_400_and_source_error_to_503(self):
        with patch.object(server.CACHE, "get_kline", side_effect=ValueError("分钟频率仅支持 1/5/15/30/60")):
            status, body = self.request("/api/market/kline?code=600519&period=minute&freq=7")
        self.assertEqual(status, 400)
        self.assertIn("分钟频率", body["message"])
        with patch.object(server.CACHE, "get_kline", side_effect=server.DataUnavailable("K 线源不可用")):
            status, body = self.request("/api/market/kline?code=600519&period=day")
        self.assertEqual(status, 503)
        self.assertIn("K 线源不可用", body["message"])

    def test_intraday_and_quote_routes(self):
        intraday = {"code": "600519", "frequency": "分时", "hasAverage": True,
                    "bars": [{"t": "09:30", "d": "2026-11-05 09:30", "p": 1446.7,
                              "avg": 1446.7, "v": 401.0}]}
        quote = {"code": "600519", "price": 1452.0, "quoteStatus": "已收盘", "orderBook": None,
                 "orderBookNote": "五档来源暂不可用"}
        with patch.object(server.CACHE, "get_intraday", return_value=intraday), \
             patch.object(server.CACHE, "get_quote", return_value=quote):
            status, body = self.request("/api/market/intraday?code=600519")
            self.assertEqual(status, 200)
            self.assertEqual(body["bars"][0]["avg"], 1446.7)
            status, body = self.request("/api/market/quote?code=600519")
            self.assertEqual(status, 200)
            self.assertIsNone(body["orderBook"])
            self.assertIn("orderBookNote", body)

    def test_detail_routes_map_errors(self):
        with patch.object(server.CACHE, "get_intraday", side_effect=ValueError("代码不合法")):
            status, body = self.request("/api/market/intraday?code=bad")
        self.assertEqual(status, 400)
        self.assertIn("代码不合法", body["message"])
        with patch.object(server.CACHE, "get_quote", side_effect=server.DataUnavailable("报价源不可用")):
            status, body = self.request("/api/market/quote?code=600519")
        self.assertEqual(status, 503)
        self.assertIn("报价源不可用", body["message"])


if __name__ == "__main__":
    unittest.main()
