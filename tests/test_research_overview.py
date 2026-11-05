import json
import tempfile
import unittest

from backend.research import overview, runs


DECISION = """**Rating**: Underweight

**Executive Summary**: 自 624.58 起压缩敞口，先降到 20%–30%，不追高。

**Investment Thesis**: 结构仍站在 10EMA 617.03 上方，但高点 739.03→690.00→663.00 逐级下移。赔率账不占优：第一目标 690–696 仅 +10.5%，结构止损 565 为 −9.5%。基本面、新闻和宏观均有 DATA_UNAVAILABLE，不能把缺失当成没有风险。

**Price Target**: not provided

**Time Horizon**: 1–3 个月，跌破 617.03 再评估，财报后观察。
"""


class OverviewTests(unittest.TestCase):
    def run_dict(self):
        return {
            "id": "run-0123456789abcdef", "status": "complete", "ticker": "688836.SS",
            "rating": "Underweight", "decision": DECISION,
            "dataGaps": [{"tool": "get_news", "reason": "返回为空或内容过少"},
                         {"tool": "get_fundamentals", "reason": "DATA_UNAVAILABLE"}],
            "missingRoles": [], "dataSources": ["腾讯财经日 K 线（前复权，49 条）· 688836.SS"],
            "roles": {
                "ta-portfolio-manager": {"status": "done", "report": DECISION},
                "ta-risk-conservative": {"status": "done", "report": "下行风险：高估值和缺失的解禁时间表需要观察。"},
                "ta-trader": {"status": "done", "report": "**Reasoning**：跌破 617.03 后减仓。"},
            },
        }

    def test_build_uses_saved_report_sections_and_marks_missing_data(self):
        result = overview.build(self.run_dict())
        self.assertEqual(result["ratingLabel"], "减持")
        self.assertIn("自 624.58", result["conclusion"])
        self.assertTrue(result["limited"])
        self.assertIn("2 处资料缺口", result["coverage"])
        self.assertTrue(result["keyEvidence"])
        self.assertTrue(any("缺失资料" in item for item in result["risks"]))
        self.assertTrue(result["watch"])
        self.assertNotIn("not provided", " ".join(result["watch"]))
        self.assertIn("DATA_UNAVAILABLE", result["coverage"])

    def test_complete_run_without_gaps_is_not_marked_limited(self):
        run = self.run_dict()
        run["dataGaps"] = []
        run["decision"] = DECISION.split("**Investment Thesis**")[0] + "**Time Horizon**: 1–3 个月。"
        run["roles"] = {"ta-portfolio-manager": {"status": "done", "report": run["decision"]}}
        result = overview.build(run)
        self.assertFalse(result["limited"])
        self.assertIn("未识别到资料缺口", result["coverage"])

    def test_missing_materials_are_not_invented(self):
        self.assertIsNone(overview.build({"status": "running"}))
        empty = overview.build({"status": "partial", "decision": "", "roles": {}})
        self.assertIsNone(empty)

    def test_ensure_uses_stored_overview_or_historical_fallback(self):
        run = self.run_dict()
        run["overview"] = {"conclusion": "已存总览", "ratingLabel": "减持"}
        self.assertEqual(overview.ensure(run)["conclusion"], "已存总览")
        run.pop("overview")
        fallback = overview.ensure(run)
        self.assertTrue(fallback["historicalFallback"])
        self.assertIn("未新增事实", fallback["notice"])
        public = runs.public_run(run)
        self.assertEqual(public["overview"]["conclusion"], fallback["conclusion"])
        self.assertNotIn("decision", public.get("overview", {}))

    def test_final_event_persists_an_overview_for_new_runs(self):
        run = self.run_dict()
        run.pop("overview", None)
        with tempfile.TemporaryDirectory() as tmp:
            manager = runs.RunManager(runs_dir=tmp, command=None)
            manager.runs[run["id"]] = run
            manager._handle(run["id"], json.dumps({
                "type": "final", "rating": "Underweight", "decision": DECISION,
                "missingRoles": [], "dataSources": ["腾讯财经日 K 线（前复权，49 条）· 688836.SS"],
            }), "")
            stored = manager.runs[run["id"]]
            self.assertIn("overview", stored)
            self.assertFalse(stored["overview"]["historicalFallback"])
            self.assertEqual(stored["overview"]["ratingLabel"], "减持")
            self.assertTrue(stored["overview"]["limited"])


if __name__ == "__main__":
    unittest.main()
