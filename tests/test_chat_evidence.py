import datetime as dt
import unittest
from unittest.mock import patch

from backend.assistant import evidence
from backend.data import cn_research


class ChatEvidenceTests(unittest.TestCase):
    def test_historical_news_window_and_annual_statements_reach_the_adapter(self):
        seen = []

        def source(label):
            def fetch(*args, **kwargs):
                seen.append((label, args, kwargs))
                return label + " evidence"
            return fetch

        with patch.object(cn_research, "get_fundamentals", source("facts")), \
             patch.object(cn_research, "get_cashflow", source("cash")), \
             patch.object(cn_research, "get_news", source("news")):
            blocks, sources, records = evidence.collect("600519 年度财务与公告 2025-01-01 至 2025-03-31",
                [{"code": "600519", "name": "贵州茅台"}], lambda _: True, dt.date(2026, 11, 4))
        self.assertIn(("cash", ("600519.SS", "annual", "2025-03-31"), {}), seen)
        self.assertIn(("news", ("600519.SS", "2025-01-01", "2025-03-31"), {"max_pages": 1}), seen)
        self.assertEqual([r["status"] for r in records], ["ok", "ok"])
        self.assertEqual(len(blocks), 3)
        self.assertEqual(len(sources), 2)

    def test_partial_financial_failure_keeps_available_data_and_marks_the_tool_partial(self):
        with patch.object(cn_research, "get_fundamentals", return_value="ANNOUNCED_FINANCIAL_FACTS"), \
             patch.object(cn_research, "get_cashflow", side_effect=OSError("private")):
            blocks, sources, records = evidence.collect("600519 财报", [{"code": "600519"}], lambda _: True)
        self.assertIn("ANNOUNCED_FINANCIAL_FACTS", blocks[0]["text"])
        self.assertIn("暂时未能取得", blocks[1]["text"])
        self.assertEqual(records[0]["status"], "partial")
        self.assertEqual(len(sources), 1)
        self.assertNotIn("private", str(blocks))

    def test_unknown_company_and_unsupported_market_do_not_call_the_source(self):
        for stocks, reason in (([], "未识别"), ([{"code": "920001"}], "该市场尚未接入")):
            with patch.object(cn_research, "get_fundamentals", side_effect=AssertionError("must not call")):
                blocks, sources, records = evidence.collect("公司财务", stocks, lambda _: True)
            self.assertEqual(records[0]["status"], "no_data")
            self.assertIn(reason, records[0]["reason"])
            self.assertEqual(sources, [])
            self.assertIn(reason, blocks[0]["text"])
