import sys
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import URLError

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "vendor" / "TradingAgents"))

from backend.data import cn_research


class ChinaResearchAdapterTests(unittest.TestCase):
    def test_rows_respect_the_as_of_notice_date(self):
        payload = {"result": {"data": [
            {"REPORT_DATE": "2026-09-30 00:00:00", "NOTICE_DATE": "2026-10-31 00:00:00", "VALUE": 1},
            {"REPORT_DATE": "2026-09-30 00:00:00", "NOTICE_DATE": "2026-11-10 00:00:00", "VALUE": 2},
            {"REPORT_DATE": "2025-12-31 00:00:00", "REPORTDATE": "2025-12-31 00:00:00", "VALUE": 3},
        ]}}
        with patch.object(cn_research, "_datacenter", return_value=payload):
            rows = cn_research._rows("RPT_DSMK", "600519", cn_research._as_of("2026-11-03"))
        self.assertEqual([row["VALUE"] for row in rows], [1, 3])

    def test_fundamentals_include_period_and_source(self):
        rows = [{"REPORT_DATE": "2026-09-30", "NOTICE_DATE": "2026-10-29", "TOTAL_OPERATE_INCOME": 100,
                 "PARENT_NETPROFIT": 20, "BASIC_EPS": 1.5, "BPS": 2, "WEIGHTAVG_ROE": 10,
                 "XSMLL": 30, "YSTZ": 11, "SJLTZ": 12, "SECURITY_NAME_ABBR": "宇树科技"}]
        with patch.object(cn_research, "_quote", return_value={}), patch.object(cn_research, "_rows", return_value=rows):
            out = cn_research.get_fundamentals("688836.SS", "2026-11-03")
        self.assertIn("688836", out)
        self.assertIn("2026-09-30", out)
        self.assertIn("东方财富", out)
        self.assertIn("TOTAL" if False else "营业总收入", out)

    def test_news_window_without_records_is_not_silently_empty(self):
        with patch.object(cn_research, "_news_rows", return_value=[]):
            out = cn_research.get_news("688836.SS", "2026-10-20", "2026-11-03")
        self.assertIn("NO_DISCLOSURE_IN_SOURCE", out)
        self.assertIn("不等于", out)

    def test_insider_no_records_is_a_coverage_limit_not_no_trades(self):
        with patch.object(cn_research, "_rows", return_value=[]):
            out = cn_research.get_insider_transactions("688836.SS", "2026-11-03")
        self.assertIn("NO_DISCLOSURE_IN_SOURCE", out)
        self.assertIn("不等于", out)

    def test_us_macro_is_not_used_for_an_a_share(self):
        with self.assertRaises(Exception) as caught:
            cn_research.get_macro_indicators("fed_funds_rate", "2026-11-03", 365)
        self.assertIn("FRED", str(caught.exception))
        self.assertIn("美国", str(caught.exception))

    def test_failed_source_enters_cooldown_instead_of_retrying_every_tool(self):
        cn_research._CACHE.clear()
        cn_research._COOLDOWN.clear()
        with patch.object(cn_research, "urlopen", side_effect=URLError("rate limited")):
            with self.assertRaises(Exception) as first:
                cn_research._request("https://example.invalid/data?x=1", "测试来源")
            with self.assertRaises(Exception) as second:
                cn_research._request("https://example.invalid/data?x=2", "测试来源")
        self.assertNotIn("HTTP", str(first.exception))
        self.assertIn("冷却", str(second.exception))
        cn_research._COOLDOWN.clear()

    def test_china_cpi_labels_country_definition_and_units(self):
        rows = [{"REPORT_DATE": "2026-09-01", "TIME": "2026年09月份", "NATIONAL_SAME": 0.9,
                 "NATIONAL_SEQUENTIAL": 0.2, "NATIONAL_BASE": 100.9}]
        with patch.object(cn_research, "_rows", return_value=rows):
            out = cn_research.get_macro_indicators("cpi", "2026-11-03", 365)
        self.assertIn("国家/地区：中国", out)
        self.assertIn("居民消费价格指数", out)
        self.assertIn("月度", out)
        self.assertIn("全国同比", out)
        self.assertIn("发布日期：来源接口未返回", out)


if __name__ == "__main__":
    unittest.main()
