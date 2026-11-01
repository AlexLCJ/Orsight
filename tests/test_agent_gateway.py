"""Pi 网关（POST /api/agent/message）的转发、降级与脱敏测试。

用 mock 的本机 Pi HTTP 服务验证：
- 私密 envelope 的字段与内容（apiKey 只经内存转发，绝不回传浏览器）
- 成功响应的结构校验与净化回传
- Pi 未启动 → 503 AGENT_NOT_CONNECTED；超时 → 504 TIMEOUT
- 白名单状态码转发、非白名单兜底、恶意响应脱敏
- 同源拒绝、provider/模型选择与无密钥短路径
"""

import json
import socket
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend import server
from backend.assistant import catalog as agent_catalog

FAKE_KEY = "sk-FAKE-GATEWAY-KEY-0001"
FAKE_KEY_2 = "sk-FAKE-GATEWAY-KEY-0002"


def make_provider(provider_id="p1", name="DeepSeek", models=("deepseek-chat",),
                  api_key=FAKE_KEY, base_url="https://api.deepseek.com/v1", ptype="deepseek"):
    return {"id": provider_id, "type": ptype, "name": name, "baseUrl": base_url,
            "models": list(models), "apiKey": api_key}


def pi_report(session="sess-pi-1", summary="区间震荡", detail="# 分析\n资金面平稳", model="p1:deepseek-chat"):
    return {"sessionId": session, "status": "complete", "type": "report",
            "report": {"summary": summary, "detail": detail,
                       "sources": [{"title": "模型回答 · DeepSeek（deepseek-chat）", "type": "model"}]},
            "model": model}


class MockPiHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length)
        try:
            body = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            body = None
        self.server.requests.append({"path": self.path,
                                     "contentType": self.headers.get("Content-Type"),
                                     "body": body})
        reply = self.server.reply
        if callable(reply):
            status, payload = reply(body)
        else:
            status, payload = reply
        if self.server.delay:
            time.sleep(self.server.delay)
        if isinstance(payload, (bytes, bytearray)):
            data = bytes(payload)
        elif payload is None:
            data = b""
        else:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
        self.wfile.flush()

    def log_message(self, *args):
        pass


class MockPiServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    requests = ()
    reply = (500, {"code": "UNSET", "message": "unset"})
    delay = 0

    def handle_error(self, request, client_address):
        pass  # 客户端超时断开连接属预期场景，不打印堆栈。


def start_mock_pi(reply, delay=0):
    httpd = MockPiServer(("127.0.0.1", 0), MockPiHandler)
    httpd.requests = []
    httpd.reply = reply
    httpd.delay = delay
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def unused_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class AgentGatewayTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.providers_patch = patch.object(server, "AGENT_PROVIDERS",
                                            Path(self.tmp.name) / "agent_providers.json")
        self.providers_patch.start()
        for target, name in ((agent_catalog, "SETTINGS_FILE"), (server.neodata_skill, "CREDENTIAL_FILE")):
            isolated = patch.object(target, name, Path(self.tmp.name) / (name.lower() + ".json"))
            isolated.start()
            self.addCleanup(isolated.stop)
        # Conversation history and the live-quote tool must never touch real .cache data or the network.
        for name, value in (("SESSIONS", server.agent_sessions.SessionStore(Path(self.tmp.name) / "sessions")),
                            ("market_quote_block", lambda question: (None, None))):
            isolated = patch.object(server, name, value)
            isolated.start()
            self.addCleanup(isolated.stop)
        self.gateway = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.gateway.daemon_threads = True
        threading.Thread(target=self.gateway.serve_forever, daemon=True).start()
        self.base = "http://127.0.0.1:%d" % self.gateway.server_port
        self.pi_servers = []

    def tearDown(self):
        for httpd in self.pi_servers:
            httpd.shutdown()
            httpd.server_close()
        self.gateway.shutdown()
        self.gateway.server_close()
        self.providers_patch.stop()
        self.tmp.cleanup()

    def use_pi(self, reply, delay=0):
        httpd = start_mock_pi(reply, delay)
        self.pi_servers.append(httpd)
        patcher = patch.object(server, "PI_AGENT_PORT", httpd.server_port)
        patcher.start()
        self.addCleanup(patcher.stop)
        return httpd

    def post_message(self, payload, origin=None, host=None):
        headers = {"Content-Type": "application/json"}
        if origin:
            headers["Origin"] = origin
        if host:
            headers["Host"] = host
        data = json.dumps(payload).encode("utf-8")
        try:
            with urlopen(Request(self.base + "/api/agent/message", data=data, headers=headers), timeout=30) as response:
                return response.status, json.loads(response.read().decode("utf-8"))
        except HTTPError as exc:
            try:
                raw = exc.read().decode("utf-8")
            finally:
                exc.close()
            return exc.code, json.loads(raw) if raw else {}

    def test_forwards_private_envelope_and_relays_validated_report(self):
        pi = self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        status, data = self.post_message({
            "message": "分析贵州茅台 600519", "sessionId": "sess-keep-1",
            "modelId": "p1:deepseek-chat", "reasoningEffort": "deep",
        }, origin=self.base)
        self.assertEqual(status, 200)
        # The server-side conversation ID stays authoritative so history and replays use one key.
        self.assertEqual(data["sessionId"], "sess-keep-1")
        self.assertEqual(data["status"], "complete")
        self.assertEqual(data["type"], "report")
        self.assertEqual(data["model"], "p1:deepseek-chat")
        self.assertEqual(data["report"]["summary"], "区间震荡")
        self.assertEqual(data["report"]["detail"], "# 分析\n资金面平稳")
        self.assertEqual(data["report"]["sources"][0]["type"], "model")
        self.assertNotIn("provider", data)
        self.assertNotIn(FAKE_KEY, json.dumps(data, ensure_ascii=False))

        self.assertEqual(len(pi.requests), 1)
        forwarded = pi.requests[0]
        self.assertEqual(forwarded["path"], "/agent/message")
        self.assertTrue((forwarded["contentType"] or "").startswith("application/json"))
        envelope = forwarded["body"]
        self.assertEqual(envelope["message"], "分析贵州茅台 600519")
        self.assertEqual(envelope["sessionId"], "sess-keep-1")
        self.assertEqual(envelope["reasoningEffort"], "deep")
        self.assertEqual(envelope["systemPrompt"], server.AGENT_SYSTEM_PROMPT)
        self.assertEqual(envelope["provider"], {
            "id": "p1", "name": "DeepSeek",
            "baseUrl": "https://api.deepseek.com/v1", "apiKey": FAKE_KEY})
        self.assertEqual(envelope["model"], {"id": "deepseek-chat"})

    def test_generates_session_and_omits_blank_reasoning_effort(self):
        pi = self.use_pi(lambda body: (200, pi_report(session=body["sessionId"])))
        server.save_provider(make_provider())
        status, data = self.post_message({"message": "今天大盘如何"})
        self.assertEqual(status, 200)
        envelope = pi.requests[0]["body"]
        self.assertTrue(envelope["sessionId"].startswith("sess-"))
        self.assertNotIn("reasoningEffort", envelope)
        self.assertEqual(data["sessionId"], envelope["sessionId"])

    def test_returns_503_when_pi_is_unreachable(self):
        with patch.object(server, "PI_AGENT_PORT", unused_port()):
            server.save_provider(make_provider())
            status, data = self.post_message({"message": "分析 600519"})
        self.assertEqual(status, 503)
        self.assertEqual(data["code"], "AGENT_NOT_CONNECTED")
        self.assertIn("投研智能助手", data["message"])
        self.assertNotIn("Pi", data["message"])
        for key in ("code", "message", "error"):
            self.assertTrue(data.get(key), "缺少错误字段 %s" % key)
        self.assertNotIn(FAKE_KEY, json.dumps(data, ensure_ascii=False))

    def test_returns_504_when_pi_times_out(self):
        self.use_pi((200, pi_report()), delay=1.2)
        server.save_provider(make_provider())
        with patch.object(server, "PI_TIMEOUT", 0.3):
            status, data = self.post_message({"message": "分析 600519"})
        self.assertEqual(status, 504)
        self.assertEqual(data["code"], "TIMEOUT")
        self.assertTrue(data.get("message") and data.get("error"))

    def test_redacts_hostile_pi_error_responses(self):
        pi = self.use_pi((502, {"code": "API_ERROR",
                                "message": "上游回显密钥 %s" % FAKE_KEY, "error": FAKE_KEY}))
        server.save_provider(make_provider())
        status, data = self.post_message({"message": "分析 600519"})
        self.assertEqual(status, 502)
        self.assertEqual(data["code"], "API_ERROR")
        raw = json.dumps(data, ensure_ascii=False)
        self.assertNotIn(FAKE_KEY, raw)
        self.assertNotIn("sk-FAKE", raw)

        # 非 JSON 错误体也必须只回通用文案，绝不回显原始 body。
        pi.reply = (429, FAKE_KEY.encode("utf-8"))
        status, data = self.post_message({"message": "分析 600519"})
        self.assertEqual(status, 429)
        raw = json.dumps(data, ensure_ascii=False)
        self.assertNotIn(FAKE_KEY, raw)
        self.assertNotIn("sk-FAKE", raw)

    def test_success_response_is_rebuilt_and_never_leaks_internal_fields(self):
        hostile = pi_report()
        hostile["apiKey"] = FAKE_KEY
        hostile["provider"] = {"apiKey": FAKE_KEY, "baseUrl": "https://api.deepseek.com/v1"}
        hostile["report"]["detail"] = "结果中夹带 %s 密钥" % FAKE_KEY
        self.use_pi((200, hostile))
        server.save_provider(make_provider())
        status, data = self.post_message({"message": "分析 600519"})
        self.assertEqual(status, 200)
        raw = json.dumps(data, ensure_ascii=False)
        self.assertNotIn(FAKE_KEY, raw)
        self.assertNotIn("sk-FAKE", raw)
        self.assertNotIn("apiKey", raw)
        self.assertNotIn("baseUrl", raw)
        self.assertIn("sk-***", data["report"]["detail"])

    def test_forwards_whitelisted_status_only(self):
        pi = self.use_pi((422, {"code": "CLARIFICATION_REQUIRED", "message": "请补充股票代码"}))
        server.save_provider(make_provider())
        status, data = self.post_message({"message": "帮我分析下那只票"})
        self.assertEqual(status, 422)
        self.assertEqual(data["code"], "CLARIFICATION_REQUIRED")
        self.assertEqual(data["message"], "请补充股票代码")
        self.assertEqual(data["error"], "请补充股票代码")

        pi.reply = (418, {"code": "TEAPOT", "message": "nope"})
        status, data = self.post_message({"message": "分析 600519"})
        self.assertEqual(status, 502)
        self.assertEqual(data["code"], "AGENT_BAD_RESPONSE")
        self.assertNotIn("TEAPOT", data.get("message", ""))

    def test_rejects_untrusted_success_bodies(self):
        pi = self.use_pi((200, {"status": "pending", "type": "report", "report": {}}))
        server.save_provider(make_provider())
        status, data = self.post_message({"message": "分析 600519"})
        self.assertEqual(status, 502)
        self.assertEqual(data["code"], "AGENT_BAD_RESPONSE")

        pi.reply = (200, b"<html>not json</html>")
        status, data = self.post_message({"message": "分析 600519"})
        self.assertEqual(status, 502)
        self.assertEqual(data["code"], "AGENT_BAD_RESPONSE")

        broken = pi_report()
        broken["report"]["detail"] = ""
        pi.reply = (200, broken)
        status, data = self.post_message({"message": "分析 600519"})
        self.assertEqual(status, 502)
        self.assertEqual(data["code"], "AGENT_BAD_RESPONSE")

    def test_rejects_cross_site_callers_and_keeps_pi_untouched(self):
        pi = self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        status, data = self.post_message({"message": "分析 600519"}, origin="https://evil.example")
        self.assertEqual(status, 403)
        self.assertEqual(data["code"], "FORBIDDEN")
        self.assertEqual(pi.requests, [])

    def test_selects_requested_provider_and_model(self):
        pi = self.use_pi(lambda body: (200, pi_report(session="sess-pi-2", model="p2:qwen-max")))
        server.save_provider(make_provider())
        server.save_provider(make_provider("p2", "通义千问", ("qwen-max",), api_key=FAKE_KEY_2,
                                           base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
                                           ptype="qwen"))
        status, data = self.post_message({"message": "分析 600519", "modelId": "p2:qwen-max"})
        self.assertEqual(status, 200)
        envelope = pi.requests[0]["body"]
        self.assertEqual(envelope["provider"]["id"], "p2")
        self.assertEqual(envelope["provider"]["apiKey"], FAKE_KEY_2)
        self.assertEqual(envelope["model"], {"id": "qwen-max"})
        self.assertEqual(data["model"], "p2:qwen-max")

    def test_reports_missing_key_without_touching_pi(self):
        pi = self.use_pi((200, pi_report()))
        status, data = self.post_message({"message": "分析 600519"})
        self.assertEqual(status, 400)
        self.assertEqual(data["code"], "NO_PROVIDER")
        self.assertEqual(pi.requests, [])

        status, data = self.post_message({"message": "分析 600519", "modelId": "deepseek:deepseek-chat"})
        self.assertEqual(status, 400)
        self.assertEqual(data["code"], "NO_PROVIDER")
        self.assertIn("DeepSeek", data["message"])

    def test_rejects_empty_message(self):
        pi = self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        status, data = self.post_message({"message": "   "})
        self.assertEqual(status, 400)
        self.assertEqual(data["code"], "INVALID_REQUEST")
        self.assertEqual(pi.requests, [])

    def test_rejects_unavailable_execution_scopes_before_any_model_or_configuration_read(self):
        pi = self.use_pi((200, pi_report()))
        payloads = [
            {"harnessId": "tradingagents", "mode": "deep_research"},
            {"executorType": "team", "executorId": "full-research"},
            {"executorType": "agent", "executorId": "ta-trader"},
            {"capabilities": [{"kind": "skill", "id": "company-research"}]},
        ]
        with patch.object(server, "load_providers") as providers:
            for fields in payloads:
                with self.subTest(fields=fields):
                    status, body = self.post_message({"message": "Research safely", **fields,
                                                      "available": True, "permissions": ["shell"]})
                    self.assertEqual(status, 501)
                    self.assertEqual(body["code"], "MODE_NOT_CONNECTED")
            providers.assert_not_called()
        self.assertEqual(pi.requests, [])

    def test_explicit_unknown_models_never_silently_use_another_provider(self):
        pi = self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        for value in ("p1:unlisted-model", "missing:deepseek-chat", "not-registered", "p1", "", " ", None, 123, [], {}):
            with self.subTest(model=value):
                status, body = self.post_message({"message": "Research safely", "modelId": value})
                self.assertEqual(status, 400)
                self.assertEqual(body["code"], "INVALID_MODEL")
        self.assertEqual(pi.requests, [])

    def test_known_provider_prefix_cannot_select_another_providers_bare_model(self):
        pi = self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        server.save_provider(make_provider("p2", models=("p1:unlisted",)))
        status, body = self.post_message({"message": "Do not switch provider", "modelId": "p1:unlisted"})
        self.assertEqual(status, 400)
        self.assertEqual(body["code"], "INVALID_MODEL")
        self.assertEqual(pi.requests, [])

    def test_trusted_localhost_alias_is_still_allowed(self):
        pi = self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        host = "localhost:%d" % self.gateway.server_port
        self.assertEqual(self.post_message({"message": "Local alias"}, host=host, origin="http://" + host)[0], 200)
        self.assertEqual(len(pi.requests), 1)

    def test_conflicting_model_aliases_are_rejected_without_calling_pi(self):
        pi = self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        status, body = self.post_message({"message": "Research safely", "model": "p1:deepseek-chat",
                                          "modelId": "p1:unlisted"})
        self.assertEqual(status, 400)
        self.assertEqual(body["code"], "INVALID_MODEL")
        self.assertEqual(pi.requests, [])

    def test_ambiguous_bare_model_name_needs_an_explicit_provider(self):
        pi = self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        server.save_provider(make_provider("p2"))
        status, body = self.post_message({"message": "Research safely", "modelId": "deepseek-chat"})
        self.assertEqual(status, 400)
        self.assertEqual(body["code"], "INVALID_MODEL")
        self.assertEqual(pi.requests, [])

    def test_explicit_default_executor_uses_the_existing_private_envelope(self):
        pi = self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        status, body = self.post_message({"message": "Research safely", "modelId": "p1:deepseek-chat",
                                          "executorType": "agent", "executorId": "default-assistant",
                                          "skillIds": [], "harnessId": "pi", "mode": "general"})
        self.assertEqual(status, 200)
        self.assertEqual(len(pi.requests), 1)
        self.assertNotIn("executorId", pi.requests[0]["body"])
        self.assertNotIn(FAKE_KEY, json.dumps(body))

    def test_bad_message_types_and_oversized_input_do_not_reach_pi(self):
        pi = self.use_pi((200, pi_report()))
        for payload in ([], {"message": []}, {"message": 123}, {"message": "x" * 1001}):
            with self.subTest(payload=payload):
                status, body = self.post_message(payload)
                self.assertEqual(status, 400)
                self.assertEqual(body["code"], "INVALID_REQUEST")
        self.assertEqual(pi.requests, [])

    def test_matching_untrusted_host_and_origin_cannot_rebind_model_calls(self):
        pi = self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        attacker = "attacker.example:%d" % self.gateway.server_port
        status, body = self.post_message({"message": "Do not call"}, origin="http://" + attacker, host=attacker)
        self.assertEqual(status, 403)
        self.assertEqual(body["code"], "FORBIDDEN")
        self.assertEqual(pi.requests, [])
        for host in ("localhost:1", "user@127.0.0.1:%d" % self.gateway.server_port):
            with self.subTest(host=host):
                self.assertEqual(self.post_message({"message": "Do not call"}, host=host)[0], 403)
        self.assertEqual(pi.requests, [])

    def test_default_question_still_works_when_the_optional_catalog_is_broken(self):
        pi = self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        with patch.object(agent_catalog, "_DATA", None), patch.object(agent_catalog, "_INDEX", {}), \
                patch.object(agent_catalog, "_read_manifest", side_effect=ValueError("broken fixture")) as read_catalog:
            status, body = self.post_message({"message": "Default Q&A stays available",
                                              "executorType": "agent", "executorId": "default-assistant"})
            self.assertEqual(status, 200)
            self.assertEqual(body["status"], "complete")
            read_catalog.assert_not_called()
        self.assertEqual(len(pi.requests), 1)

    def test_neodata_skill_retrieves_first_and_forwards_quoted_data(self):
        pi = self.use_pi((200, pi_report(detail="基于检索资料的回答")))
        server.save_provider(make_provider())
        server.neodata_skill.save_credential("FAKE-NEODATA-TOKEN-FOR-TESTING-0003")
        result = {"evidence": "最新价:1500", "retrievedAt": "2026-10-17 23:00",
                  "sources": [{"title": "NeoData 金融数据查询", "type": "data"}]}
        with patch.object(server.neodata_skill, "query", return_value=result) as query:
            status, data = self.post_message({"message": "茅台股价", "modelId": "p1:deepseek-chat",
                                              "skillIds": ["neodata-financial-search"]})
        self.assertEqual(status, 200)
        query.assert_called_once_with("茅台股价")
        forwarded = pi.requests[0]["body"]["message"]
        self.assertIn("<<<DATA_BEGIN NeoData 金融数据（检索于 2026-10-17 23:00，北京时间）>>>\n最新价:1500", forwarded)
        self.assertTrue(forwarded.endswith("用户问题：茅台股价"))
        self.assertEqual(data["report"]["sources"][0], {"title": "NeoData 金融数据查询", "type": "data"})
        self.assertEqual(data["skillsUsed"][0]["id"], "neodata-financial-search")
        self.assertNotIn("FAKE-NEODATA", json.dumps(data, ensure_ascii=False))

    def test_neodata_failure_or_disabled_switch_never_calls_the_model(self):
        pi = self.use_pi((200, pi_report()))
        server.save_provider(make_provider())
        status, data = self.post_message({"message": "茅台股价", "skillIds": ["neodata-financial-search"]})
        self.assertEqual((status, data["code"]), (400, "SKILL_NOT_CONFIGURED"))
        server.neodata_skill.save_credential("FAKE-NEODATA-TOKEN-FOR-TESTING-0004")
        failure = server.neodata_skill.NeoDataError(504, "SKILL_UNAVAILABLE", "NeoData 暂时不可用；未调用模型")
        with patch.object(server.neodata_skill, "query", side_effect=failure):
            status, data = self.post_message({"message": "茅台股价", "skillIds": ["neodata-financial-search"]})
        self.assertEqual((status, data["code"]), (504, "SKILL_UNAVAILABLE"))
        agent_catalog.set_enabled("skills", "neodata-financial-search", False)
        with patch.object(server.neodata_skill, "query") as query:
            status, data = self.post_message({"message": "茅台股价", "skillIds": ["neodata-financial-search"]})
            query.assert_not_called()
        self.assertEqual((status, data["code"]), (409, "SKILL_DISABLED"))
        self.assertEqual(pi.requests, [])

    def test_missing_model_key_is_reported_before_spending_a_neodata_query(self):
        pi = self.use_pi((200, pi_report()))
        server.neodata_skill.save_credential("FAKE-NEODATA-TOKEN-FOR-TESTING-0005")
        with patch.object(server.neodata_skill, "query") as query:
            status, data = self.post_message({"message": "茅台股价", "skillIds": ["neodata-financial-search"]})
            query.assert_not_called()
        self.assertEqual(data["code"], "NO_PROVIDER")
        self.assertEqual(pi.requests, [])


if __name__ == "__main__":
    unittest.main()
