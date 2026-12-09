"""Source-backed Agent definitions, without importing a model framework."""

import unittest

from backend.assistant import catalog


class BlueprintTests(unittest.TestCase):
    def test_news_exposes_real_tools_and_injected_parameter(self):
        definition = catalog.get_entry("agents", "ta-news")["blueprint"]
        self.assertEqual(definition["mode"], "tool-loop")
        self.assertEqual(definition["reportKey"], "news_report")
        self.assertEqual([tool["id"] for tool in definition["tools"]],
                         ["get_news", "get_global_news", "get_macro_indicators", "get_prediction_markets"])
        params = definition["tools"][0]["parameters"]
        self.assertTrue(next(p for p in params if p["name"] == "trade_date")["injected"])
        self.assertFalse(next(p for p in params if p["name"] == "start_date")["injected"])
        self.assertIn("news researcher", " ".join(b["text"] for b in definition["blocks"]).lower())
        self.assertIn("{current_date}", definition["blocks"][1]["text"])

    def test_sentiment_prefetch_is_not_a_model_tool_loop(self):
        definition = catalog.get_entry("agents", "ta-sentiment")["blueprint"]
        self.assertEqual(definition["mode"], "prefetch")
        self.assertEqual([t["id"] for t in definition["tools"]],
                         ["get_news", "fetch_stocktwits_messages", "fetch_reddit_posts"])
        context = next(b for b in definition["blocks"] if b["id"] == "context")
        self.assertNotIn("tool_names", context["variables"])
        self.assertIn("{news_block}", next(b for b in definition["blocks"] if b["id"] == "task")["text"])

    def test_all_roles_have_source_templates_and_detached_data(self):
        full = catalog.get_entry("teams", "full-research")
        for role in full["members"] + [catalog.get_entry("agents", "default-assistant")]:
            with self.subTest(role=role["id"]):
                definition = catalog.get_entry("agents", role["id"])["blueprint"]
                if role["id"] != "default-assistant":
                    self.assertEqual(catalog.get_entry("agents", role["id"])["executorTeamId"], "full-research")
                self.assertTrue(definition["blocks"])
                self.assertTrue(all(b["text"] and b["source"] for b in definition["blocks"]))
                if role["id"] not in ("default-assistant", "ta-news", "ta-fundamentals", "ta-technical", "ta-sentiment"):
                    self.assertEqual(definition["mode"], "report")
                    self.assertEqual(definition["tools"], [])
                definition["blocks"].clear()
                self.assertTrue(catalog.get_entry("agents", role["id"])["blueprint"]["blocks"])

    def test_overview_keeps_members_inside_team_and_filters_standalone(self):
        result = catalog.list_catalog("teams")
        self.assertEqual([e["id"] for e in result["items"]], ["full-research"])
        self.assertEqual([e["id"] for e in result["standaloneAgents"]], ["default-assistant"])
        self.assertEqual(catalog.list_catalog("teams", query="基本面")["standaloneAgents"], [])
        self.assertNotIn("blueprint", result["standaloneAgents"][0])

    def test_state_outputs_and_optional_default_data_match_the_runtime(self):
        for role, field in (("ta-bull", "investment_debate_state"), ("ta-research-manager", "investment_plan"),
                            ("ta-trader", "trader_investment_plan"), ("ta-risk-neutral", "risk_debate_state"),
                            ("ta-portfolio-manager", "final_trade_decision")):
            self.assertEqual(catalog.get_entry("agents", role)["blueprint"]["reportKey"], field)
        default = catalog.get_entry("agents", "default-assistant")["blueprint"]
        self.assertEqual(default["mode"], "prefetch")
        self.assertIn("neodata-financial-search", [t["id"] for t in default["tools"]])
        self.assertTrue(all(t["condition"] for t in default["tools"]))


if __name__ == "__main__":
    unittest.main()
