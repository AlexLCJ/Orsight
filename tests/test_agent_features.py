"""Server features added for the full assistant: method Skills, idempotent history, follow-ups,
live quotes, stock resolution, provider connection tests, Skill import and capability switches.

Everything runs against local fakes: a mock Pi runtime, a mock OpenAI-compatible provider and
an in-memory quote snapshot. No paid model or external network is used.
"""

import base64
import io
import json
import os
import threading
import unittest
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, urlopen

from backend import server
from backend.assistant import catalog as agent_catalog
from backend.assistant import sessions as agent_sessions
from backend.assistant import skills as agent_skills
from backend.research import runs as research_runs
try:
    from test_agent_gateway import FAKE_KEY, make_provider, pi_report, start_mock_pi
except ImportError:  # run as tests.test_agent_features from the project root
    from tests.test_agent_gateway import FAKE_KEY, make_provider, pi_report, start_mock_pi

SNAPSHOT = {"retrievedAt": "2026-10-21T02:00:00+00:00", "stale": False, "stocks": [
    {"code": "600519", "name": "贵州茅台", "exchange": "上海", "price": 1500.5, "pct": 1.23, "change": 18.2,
     "amount": 5.2e9, "turnover": 0.41, "amplitude": 2.1, "pe": 22.5, "mktcap": 1.88e12, "floatMktcap": 1.88e12},
    {"code": "601318", "name": "中国平安", "exchange": "上海", "price": 50.1, "pct": -0.5, "change": -0.25,
     "amount": 3e9, "turnover": 0.3, "amplitude": 1.0, "pe": 8.1, "mktcap": 9e11, "floatMktcap": 5e11},
    {"code": "000001", "name": "平安银行", "exchange": "深圳", "price": 11.2, "pct": 0.1, "change": 0.01,
     "amount": 1e9, "turnover": 0.5, "amplitude": 1.2, "pe": 5.0, "mktcap": 2e11, "floatMktcap": 2e11},
]}
FINISHED_RUN = {"id": "run-00000000000000aa", "status": "complete", "ticker": "600519.SS", "tradeDate": "2026-10-20",
                "modelName": "DeepSeek · deepseek-chat", "dataGaps": [{"reason": "情绪资料为空"}],
                "roles": {"ta-portfolio-manager": {"status": "done", "report": "FINAL_DECISION_TEXT"},
                          "ta-trader": {"status": "done", "report": "TRADER_PLAN_TEXT"}}}


class ProviderHandler(BaseHTTPRequestHandler):
    def _reply(self, status, payload, headers=None):
        data = json.dumps(payload).encode()
        self.send_response(status)
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.server.seen.append(("GET", self.path, self.headers.get("Authorization")))
        mode = self.server.mode
        if mode == "redirect":
            return self._reply(302, {}, {"Location": "http://127.0.0.1:9/steal"})
        if mode == "auth":
            return self._reply(401, {"error": "bad key " + (self.headers.get("Authorization") or "")})
        if mode == "nolist":
            return self._reply(404, {})
        return self._reply(200, {"data": [{"id": "deepseek-chat"}, {"id": "other"}]})

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length))
        self.server.seen.append(("POST", self.path, body))
        return self._reply(200, {"choices": [{"message": {"content": "好"}}], "usage": {"prompt_tokens": 9, "completion_tokens": 1}})

    def log_message(self, *args):
        pass


class FeatureTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        for target, name, value in (
                (server, "AGENT_PROVIDERS", root / "providers.json"),
                (agent_catalog, "SETTINGS_FILE", root / "caps.json"),
                (server.neodata_skill, "CREDENTIAL_FILE", root / "neodata.json"),
                (agent_skills, "IMPORT_DIR", root / "imported"),
                (server, "SESSIONS", agent_sessions.SessionStore(root / "sessions")),
                (server.CACHE, "get_snapshot", lambda: dict(SNAPSHOT))):
            patcher = patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.gateway = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.gateway.daemon_threads = True
        threading.Thread(target=self.gateway.serve_forever, daemon=True).start()
        self.addCleanup(self.gateway.server_close)
        self.addCleanup(self.gateway.shutdown)
        self.base = "http://127.0.0.1:%d" % self.gateway.server_port

    def use_pi(self, reply):
        pi = start_mock_pi(reply)
        self.addCleanup(pi.server_close)
        self.addCleanup(pi.shutdown)
        patcher = patch.object(server, "PI_AGENT_PORT", pi.server_port)
        patcher.start()
        self.addCleanup(patcher.stop)
        return pi

    def use_provider(self, mode="ok"):
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), ProviderHandler)
        httpd.seen, httpd.mode = [], mode
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        server.save_provider(make_provider(base_url="http://127.0.0.1:%d/v1" % httpd.server_port, ptype="custom"))
        return httpd

    def request(self, path, method="GET", body=None, raw=None, origin=None):
        headers = {"Content-Type": "application/json"}
        if origin:
            headers["Origin"] = origin
        data = raw if raw is not None else (None if body is None else json.dumps(body).encode())
        try:
            with urlopen(Request(self.base + path, data=data, method=method, headers=headers), timeout=30) as response:
                return response.status, json.loads(response.read() or b"{}")
        except HTTPError as exc:
            try:
                return exc.code, json.loads(exc.read() or b"{}")
            finally:
                exc.close()

    def ask(self, **fields):
        return self.request("/api/agent/message", "POST", {"message": "问题", "modelId": "p1:deepseek-chat", **fields})

    # -- method Skills and quotes ------------------------------------------------------------
    def test_ordinary_chat_retrieves_company_financials_and_news_before_answering(self):
        from backend.data import cn_research
        pi = self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        with patch.object(cn_research, "get_fundamentals", return_value="FINANCIAL_EVIDENCE"), \
             patch.object(cn_research, "get_cashflow", return_value="CASHFLOW_EVIDENCE"), \
             patch.object(cn_research, "get_news", return_value="ANNOUNCEMENT_EVIDENCE"):
            status, data = self.ask(message="帮我研究贵州茅台最近的财报和公告，列出主要风险。")
        self.assertEqual(status, 200, data)
        prompt = pi.requests[0]["body"]["message"]
        self.assertIn("FINANCIAL_EVIDENCE", prompt)
        self.assertIn("CASHFLOW_EVIDENCE", prompt)
        self.assertIn("ANNOUNCEMENT_EVIDENCE", prompt)
        self.assertEqual({t["id"] for t in data["toolsUsed"]},
                         {"market-snapshot", "company-facts", "search-documents"})
        self.assertTrue(all(t["status"] == "ok" for t in data["toolsUsed"]))

    def test_failed_company_source_does_not_drop_answer_or_claim_data_was_retrieved(self):
        from backend.data import cn_research
        pi = self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        with patch.object(cn_research, "get_fundamentals", side_effect=OSError("PRIVATE_PROVIDER_DETAIL")), \
             patch.object(cn_research, "get_cashflow", side_effect=OSError("PRIVATE_PROVIDER_DETAIL")):
            status, data = self.ask(message="贵州茅台最近财报如何")
        self.assertEqual(status, 200, data)
        records = [t for t in data["toolsUsed"] if t["id"] == "company-facts"]
        self.assertEqual(records[0]["status"], "unavailable")
        self.assertIn("财务数据暂时未能取得", pi.requests[0]["body"]["message"])
        self.assertNotIn("PRIVATE_PROVIDER_DETAIL", json.dumps(data, ensure_ascii=False))
        self.assertFalse(any("东方财富" in s["title"] for s in data["report"]["sources"]))

    def test_disabled_company_tools_and_non_financial_chat_do_not_fetch_external_disclosures(self):
        from backend.data import cn_research
        self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        with patch.object(cn_research, "get_fundamentals", side_effect=AssertionError("must not fetch")), \
             patch.object(cn_research, "get_news", side_effect=AssertionError("must not fetch")):
            agent_catalog.set_enabled("tools", "company-facts", False)
            agent_catalog.set_enabled("tools", "search-documents", False)
            self.assertEqual(self.ask(message="贵州茅台财报和公告")[0], 200)
            with patch.object(server.CACHE, "get_snapshot", side_effect=AssertionError("greeting fetched market")):
                self.assertEqual(self.ask(message="你好，解释一下复利")[0], 200)

    def test_method_skill_and_live_quote_are_quoted_into_the_prompt(self):
        pi = self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        with patch.object(server.chat_evidence, "collect", return_value=([], [], [])):
            status, data = self.ask(message="贵州茅台三季报怎么样", skillIds=["earnings-analysis"])
        self.assertEqual(status, 200, data)
        prompt = pi.requests[0]["body"]["message"]
        self.assertIn("【研究方法 Skill：财报业绩解读 1.0.0-ta】", prompt)
        self.assertIn("行情快照", prompt)
        self.assertIn("贵州茅台（600519，上海）：最新价 1500.50 元，涨跌幅 +1.23%", prompt)
        self.assertIn("2026-10-21 10:00，北京时间", prompt)
        self.assertTrue(prompt.endswith("用户问题：贵州茅台三季报怎么样"))
        self.assertEqual(pi.requests[0]["body"]["systemPrompt"], server.AGENT_SYSTEM_PROMPT,
                         "Skills go into the message so the Pi session is not rebuilt")
        self.assertEqual([(s["id"], s["kind"]) for s in data["skillsUsed"]], [("earnings-analysis", "method")])
        self.assertEqual(data["toolsUsed"][0]["stocks"], [{"code": "600519", "name": "贵州茅台"}])
        self.assertEqual(data["report"]["sources"][0]["type"], "data")

    def test_quote_tool_can_be_switched_off_and_an_unavailable_snapshot_never_blocks_the_answer(self):
        pi = self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        agent_catalog.set_enabled("tools", "market-snapshot", False)
        self.assertEqual(self.ask(message="贵州茅台股价")[0], 200)
        self.assertNotIn("行情快照", pi.requests[-1]["body"]["message"])
        agent_catalog.set_enabled("tools", "market-snapshot", True)
        with patch.object(server.CACHE, "get_snapshot", side_effect=server.DataUnavailable("offline fixture")):
            status, data = self.ask(message="贵州茅台股价")
        self.assertEqual(status, 200)
        self.assertEqual(data["toolsUsed"][0]["status"], "unavailable")
        self.assertEqual(pi.requests[-1]["body"]["message"], "贵州茅台股价")

    def test_stock_names_prefer_the_longest_match_and_resolve_endpoint_lists_candidates(self):
        self.assertEqual([s["code"] for s in server.resolve_stocks("平安银行和贵州茅台")[1]], ["000001", "600519"])
        self.assertEqual([s["code"] for s in server.resolve_stocks("看看 601318")[1]], ["601318"])
        status, data = self.request("/api/agent/resolve?query=" + "%E5%B9%B3%E5%AE%89")
        self.assertEqual(status, 200)
        self.assertEqual({c["code"] for c in data["candidates"]}, {"601318", "000001"})
        self.assertEqual(self.request("/api/agent/resolve?query=")[0], 400)
        with patch.object(server.CACHE, "get_snapshot", side_effect=server.DataUnavailable("x")):
            self.assertEqual(self.request("/api/agent/resolve?query=abc")[1]["code"], "DATA_UNAVAILABLE")

    # -- history, idempotency and follow-ups ---------------------------------------------------
    def test_same_client_message_id_never_calls_the_model_twice_and_history_restores_context(self):
        pi = self.use_pi(lambda body: (200, {**pi_report(detail="回答:" + body["message"][-6:]), "contextRestored": bool(body.get("history"))}))
        server.save_provider(make_provider())
        first = self.ask(message="第一问内容", sessionId="sess-feature", clientMessageId="msg-00000001")[1]
        replay = self.ask(message="第一问内容", sessionId="sess-feature", clientMessageId="msg-00000001")[1]
        self.assertEqual(len(pi.requests), 1)
        self.assertTrue(replay["replayed"])
        self.assertEqual(replay["report"]["detail"], first["report"]["detail"])
        self.assertNotIn("history", pi.requests[0]["body"])
        second = self.ask(message="第二问内容", sessionId="sess-feature", clientMessageId="msg-00000002")[1]
        self.assertEqual(pi.requests[1]["body"]["history"], [{"role": "user", "text": "第一问内容"},
                                                              {"role": "assistant", "text": first["report"]["detail"]}])
        self.assertTrue(second["contextRestored"])
        self.assertTrue(second["persisted"])
        sessions = self.request("/api/agent/sessions")[1]["sessions"]
        self.assertEqual([(s["sessionId"], s["messageCount"]) for s in sessions], [("sess-feature", 4)])
        detail = self.request("/api/agent/sessions/sess-feature")[1]["session"]
        self.assertEqual([m["text"] for m in detail["messages"] if m["role"] == "user"], ["第一问内容", "第二问内容"])
        self.assertNotIn(FAKE_KEY, json.dumps(detail, ensure_ascii=False))
        self.assertEqual(self.request("/api/agent/sessions/sess-feature", "DELETE")[0], 200)
        self.assertEqual(self.request("/api/agent/sessions/sess-feature")[0], 404)

    def test_a_failed_request_can_be_retried_with_the_same_id(self):
        pi = self.use_pi((502, {"code": "PROVIDER_UNAVAILABLE", "message": "upstream down"}))
        server.save_provider(make_provider())
        self.assertEqual(self.ask(sessionId="sess-r", clientMessageId="msg-00000009")[0], 502)
        pi.reply = (200, pi_report())
        status, data = self.ask(sessionId="sess-r", clientMessageId="msg-00000009")
        self.assertEqual((status, data.get("replayed")), (200, None))
        self.assertEqual(len(pi.requests), 2)
        self.assertEqual(self.ask(sessionId="sess-r", clientMessageId="bad id")[1]["code"], "INVALID_REQUEST")

    def test_follow_up_quotes_a_finished_research_run_only(self):
        pi = self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        with patch.object(server.RESEARCH_RUNS, "get", return_value=dict(FINISHED_RUN)):
            status, data = self.ask(message="为什么是持有？", contextRunId=FINISHED_RUN["id"])
        self.assertEqual(status, 200, data)
        prompt = pi.requests[0]["body"]["message"]
        self.assertIn("<<<REPORT_BEGIN>>>", prompt)
        self.assertIn("FINAL_DECISION_TEXT", prompt)
        self.assertIn("资料缺口：情绪资料为空", prompt)
        self.assertEqual(data["report"]["sources"][0]["type"], "report")
        with patch.object(server.RESEARCH_RUNS, "get", return_value={**FINISHED_RUN, "status": "running"}):
            self.assertEqual(self.ask(contextRunId=FINISHED_RUN["id"])[0], 400)
        for value in ("run-1", "../x", 5):
            self.assertEqual(self.ask(contextRunId=value)[0], 400)
        self.assertEqual(len(pi.requests), 1)

    # -- provider connection test --------------------------------------------------------------
    def test_model_list_probe_reports_listed_models_and_records_the_result(self):
        provider = self.use_provider()
        status, data = self.request("/api/agent/providers/p1/test", "POST", {"mode": "models"})
        self.assertEqual(status, 200)
        self.assertTrue(data["test"]["ok"])
        self.assertEqual(data["test"]["models"], {"deepseek-chat": True})
        self.assertEqual(provider.seen[0], ("GET", "/v1/models", "Bearer " + FAKE_KEY))
        listed = self.request("/api/agent/providers")[1]["providers"][0]
        self.assertTrue(listed["lastTest"]["ok"])
        self.assertNotIn(FAKE_KEY, json.dumps(listed))
        self.assertEqual(self.request("/api/agent/models")[1]["models"][0]["status"], "ok")
        server.save_provider({**make_provider(base_url="http://127.0.0.1:1/v1"), "type": "custom"})
        self.assertIsNone(self.request("/api/agent/providers")[1]["providers"][0]["lastTest"],
                          "changing the address invalidates the old test result")

    def test_chat_probe_needs_confirmation_and_sends_one_token(self):
        provider = self.use_provider()
        status, data = self.request("/api/agent/providers/p1/test", "POST", {"mode": "chat"})
        self.assertEqual(status, 400)
        self.assertEqual(provider.seen, [])
        status, data = self.request("/api/agent/providers/p1/test", "POST", {"mode": "chat", "confirmed": True})
        self.assertTrue(data["test"]["ok"])
        method, path, body = provider.seen[0]
        self.assertEqual((method, path, body["max_tokens"], body["model"]), ("POST", "/v1/chat/completions", 1, "deepseek-chat"))

    def test_failures_are_classified_without_echoing_secrets_or_following_redirects(self):
        for mode, code in (("auth", "AUTH_FAILED"), ("redirect", "PROVIDER_ERROR"), ("nolist", "NO_MODEL_LIST")):
            with self.subTest(mode=mode):
                provider = self.use_provider(mode)
                data = self.request("/api/agent/providers/p1/test", "POST", {"mode": "models"})[1]["test"]
                self.assertEqual(data["code"], code)
                self.assertNotIn(FAKE_KEY, json.dumps(data, ensure_ascii=False))
                self.assertEqual(len(provider.seen), 1, "redirects are never followed with the key")
        server.save_provider(make_provider(base_url="http://127.0.0.1:1/v1"))
        self.assertEqual(self.request("/api/agent/providers/p1/test", "POST", {"mode": "models"})[1]["test"]["code"], "UNREACHABLE")
        self.assertEqual(self.request("/api/agent/providers/missing/test", "POST", {"mode": "models"})[0], 400)
        self.assertEqual(self.request("/api/agent/providers/p1/test", "POST", {"mode": "models", "url": "x"})[0], 400)
        self.assertEqual(self.request("/api/agent/providers/p1/test", "POST", {"mode": "models"},
                                      origin="http://evil.example")[0], 403)

    def test_loopback_provider_bypasses_http_proxy(self):
        # A local model server on 127.0.0.1 must be reached directly. Going
        # through an ambient HTTP proxy returns a gateway error instead of the
        # real connection result, which would misreport a local model as broken.
        provider = {"id": "p1", "type": "custom", "name": "Local",
                    "baseUrl": "http://127.0.0.1:1/v1", "apiKey": FAKE_KEY, "models": ["m"]}
        with patch.dict(os.environ, {"HTTP_PROXY": "http://127.0.0.1:9", "http_proxy": "http://127.0.0.1:9"}):
            result = server._provider_request(provider, "/models")
        self.assertEqual(result["status"], 0)
        self.assertEqual(result["error"], "UNREACHABLE")

    def test_remote_provider_keeps_ambient_proxy(self):
        # Remote providers still need the proxy, so the opener must not strip it.
        provider = {"id": "p1", "type": "custom", "name": "Remote",
                    "baseUrl": "https://api.example.com/v1", "apiKey": FAKE_KEY, "models": ["m"]}
        with patch.dict(os.environ, {"HTTP_PROXY": "http://127.0.0.1:9", "http_proxy": "http://127.0.0.1:9"}):
            opener = server._direct_opener(provider["baseUrl"])
        self.assertTrue(any(isinstance(handler, ProxyHandler) and handler.proxies
                            for handler in opener.handlers))

    # -- Skill import and switches over HTTP ----------------------------------------------------
    def test_skill_import_review_enable_and_delete_over_http(self):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr("SKILL.md", "---\nname: Quick Check\ndescription: 快速检查\n---\n步骤")
            archive.writestr("run.sh", "rm -rf /")
        body = {"filename": "q.zip", "data": base64.b64encode(buffer.getvalue()).decode()}
        self.assertEqual(self.request("/api/agent/skills/import", "POST", body, origin="http://evil.example")[0], 403)
        status, data = self.request("/api/agent/skills/import", "POST", body)
        self.assertEqual((status, data["skill"]["id"], data["skill"]["skippedScripts"]), (200, "imp-quick-check", ["run.sh"]))
        self.assertEqual(self.request("/api/agent/market/skills/imp-quick-check")[1]["entry"]["status"], "pending_review")
        self.assertEqual(self.request("/api/agent/skills/imported/imp-quick-check/approve", "POST", {"confirmed": False})[0], 400)
        self.assertEqual(self.request("/api/agent/skills/imported/imp-quick-check/approve", "POST", {"confirmed": True})[0], 200)
        entry = self.request("/api/agent/market/skills/imp-quick-check")[1]["entry"]
        self.assertEqual((entry["status"], entry["toggleable"], entry["enabled"]), ("available", True, True))
        self.assertEqual(self.request("/api/agent/skills/import", "POST", {"filename": "q.zip"})[0], 400)
        self.assertEqual(self.request("/api/agent/skills/imported/imp-quick-check", "DELETE")[0], 200)
        self.assertEqual(self.request("/api/agent/market/skills/imp-quick-check")[0], 404)

    def test_capability_match_returns_switch_state_for_conversational_configuration(self):
        status, data = self.request("/api/agent/capabilities/match?text=" + "%E5%85%B3%E9%97%AD%E5%8F%AF%E6%AF%94%E5%85%AC%E5%8F%B8")
        self.assertEqual(status, 200)
        self.assertEqual([(m["id"], m["toggleable"], m["enabled"]) for m in data["matches"]], [("comps-analysis", True, True)])
        self.assertEqual(self.request("/api/agent/capabilities/match?text=")[0], 400)

    def test_disabled_team_or_analysts_change_the_research_request(self):
        server.save_provider(make_provider())
        ready = patch.object(research_runs, "readiness", return_value={"ready": True, "reason": ""})
        ready.start()
        self.addCleanup(ready.stop)
        agent_catalog.set_enabled("teams", "full-research", False)
        body = {"ticker": "600519", "tradeDate": "2026-10-16", "modelId": "p1:deepseek-chat", "confirmed": True}
        status, data = self.request("/api/agent/research/runs", "POST", body)
        self.assertEqual((status, data["code"]), (409, "TEAM_DISABLED"))
        agent_catalog.set_enabled("teams", "full-research", True)
        agent_catalog.set_enabled("agents", "ta-sentiment", False)
        with patch.object(server.RESEARCH_RUNS, "create", return_value={"id": "run-00000000000000bb"}) as create:
            self.assertEqual(self.request("/api/agent/research/runs", "POST", body)[0], 202)
        self.assertEqual(create.call_args.kwargs["analysts"], ["market", "news", "fundamentals"])


if __name__ == "__main__":
    unittest.main()
