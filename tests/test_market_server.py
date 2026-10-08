import unittest
from unittest.mock import patch

import server


def sample(code, market, price):
    return {"f12": code, "f13": market, "f14": code,
            "f2": price, "f3": 1.0, "f4": 0.1, "f5": 100,
            "f6": 10000, "f18": 10.0}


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

            pages[1] = (3, [rows[0]])
            with patch.object(server, "tencent_list_page", side_effect=lambda page: pages[page]):
                with self.assertRaises(server.DataUnavailable):
                    server.fetch_tencent_universe()

    def test_kline_uses_ohlcv_and_rejects_invalid_code(self):
        payload = {"data": {"sh600519": {"day": [["2026-10-08", "10", "11", "12", "9", "100"]]}}}
        with patch.object(server, "request_json", return_value=payload):
            bars = server.fetch_kline("600519", "day")["bars"]
        self.assertEqual(bars, [{"d": "2026-10-08", "label": "10-08", "o": 10.0,
                                 "h": 12.0, "l": 9.0, "c": 11.0, "v": 100.0}])
        with self.assertRaises(ValueError):
            server.fetch_kline("../../secret", "day")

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


if __name__ == "__main__":
    unittest.main()
