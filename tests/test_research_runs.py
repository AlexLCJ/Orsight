"""TradingAgents run lifecycle: fake worker for the protocol, the real vendored graph offline."""

import json
import os
import sys
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend import server
from backend.assistant import catalog as agent_catalog
from backend.research import runs as runs
from backend.research import worker as worker

ROOT = Path(__file__).resolve().parent.parent
FAKE = [sys.executable, "-u", str(ROOT / "tests" / "fake_research_worker.py")]
SECRET = "FAKE-KEY-FOR-TESTING-RESEARCH-01"
PROVIDER = {"id": "p1", "name": "DeepSeek", "type": "deepseek", "baseUrl": "https://api.deepseek.com/v1", "apiKey": SECRET}


def wait(manager, run_id, timeout=30):
    deadline = time.time() + timeout
    while time.time() < deadline:
        run = manager.get(run_id)
        if run["status"] in runs.TERMINAL:
            return run
        time.sleep(0.1)
    raise AssertionError("run did not finish")


class InputTests(unittest.TestCase):
    def test_tickers_are_normalized_or_rejected(self):
        self.assertEqual(runs.normalize_ticker("600519"), "600519.SS")
        self.assertEqual(runs.normalize_ticker("000001"), "000001.SZ")
        self.assertEqual(runs.normalize_ticker("300750.sz"), "300750.SZ")
        self.assertEqual(runs.normalize_ticker("600519.SH"), "600519.SS")
        self.assertEqual(runs.normalize_ticker(" aapl "), "AAPL")
        self.assertEqual(runs.normalize_ticker("0700.HK"), "0700.HK")
        for bad in ("../x", "", "a b", "830799", None, "X" * 20, "600519;rm"):
            with self.subTest(bad=bad), self.assertRaises(runs.RunError):
                runs.normalize_ticker(bad)

    def test_dates_must_be_real_and_not_in_the_future(self):
        self.assertEqual(runs.normalize_date("2026-10-16"), "2026-10-16")
        for bad in ("2026-13-01", "2099-01-01", "2009-12-31", "16/10/2026", None):
            with self.subTest(bad=bad), self.assertRaises(runs.RunError):
                runs.normalize_date(bad)

    def test_worker_config_caps_output_and_disables_sdk_retries(self):
        job = {"provider": PROVIDER, "model": "selected-model", "maxOutputTokens": runs.MAX_OUTPUT_TOKENS}
        provider, config = worker.build_config(job, ROOT / ".cache" / "config-fixture", {})
        self.assertEqual(provider, "deepseek")
        self.assertEqual(config["quick_think_llm"], "selected-model")
        self.assertEqual(config["deep_think_llm"], "selected-model")
        self.assertEqual(config["max_tokens"], 4096)
        self.assertEqual(config["llm_max_retries"], 0)

    def test_total_token_limit_stops_the_next_call(self):
        with patch.object(worker, "emit"):
            usage = worker.make_usage_handler(object, 10, SECRET, token_limit=100)
            usage.on_chat_model_start({}, [])
            usage.prompt_tokens, usage.completion_tokens = 80, 20
            with self.assertRaisesRegex(RuntimeError, "TOKEN_LIMIT"):
                usage.on_chat_model_start({}, [])
        self.assertEqual(usage.calls, 1)

    def test_trace_handler_times_nodes_and_flags_empty_or_failed_tools(self):
        events = []
        with patch.object(worker, "emit", side_effect=lambda event, secret="": events.append(event)):
            trace = worker.make_trace_handler(object, SECRET)
            trace.on_chain_start({}, {}, run_id="n1", metadata={"langgraph_node": "Bull Researcher"}, name="Bull Researcher")
            trace.on_chain_start({}, {}, run_id="n2", metadata={"langgraph_node": "agent"}, name="agent")
            trace.on_chain_end({}, run_id="n2")
            trace.on_chain_end({}, run_id="n1")
            trace.on_tool_start({"name": "get_news"}, "600519", run_id="t1", metadata={"langgraph_node": "Market Analyst"})
            trace.on_tool_end("", run_id="t1")
            trace.on_tool_start({"name": "get_fundamentals"}, "600519", run_id="t2")
            trace.on_tool_end("营业收入 1000 亿元，同比增长 10%，净利润 500 亿元，经营现金流稳定，资产负债率较低。" * 2, run_id="t2")
            trace.on_tool_start({"name": "get_insider"}, "600519", run_id="t3")
            trace.on_tool_error(ValueError("x"), run_id="t3")
        nodes = [e for e in events if e["type"] == "trace" and e["kind"] == "node"]
        self.assertEqual([n["name"] for n in nodes], ["Bull Researcher"], "inner sub-graph steps are not listed")
        tools = [e for e in events if e["type"] == "trace" and e["kind"] == "tool"]
        self.assertEqual([(t["name"], t["status"]) for t in tools],
                         [("get_news", "ok"), ("get_fundamentals", "ok"), ("get_insider", "error")])
        self.assertEqual(tools[0]["node"], "Market Analyst")
        gaps = [e["tool"] for e in events if e["type"] == "gap"]
        self.assertEqual(gaps, ["get_news", "get_insider"])

    def test_model_call_limit_is_checked_before_the_next_call(self):
        with patch.object(worker, "emit") as emitted:
            usage = worker.make_usage_handler(object, 2, SECRET)
            usage.on_chat_model_start({}, [])
            usage.on_chat_model_start({}, [])
            with self.assertRaisesRegex(RuntimeError, "MODEL_CALL_LIMIT"):
                usage.on_chat_model_start({}, [])
            self.assertEqual(usage.calls, 2)
            self.assertEqual(emitted.call_count, 2)


class ProxyTests(unittest.TestCase):
    def test_macos_system_proxy_is_detected_for_cli_workers(self):
        sample = '''<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7890
  HTTPSProxy : 127.0.0.1
}'''
        env = runs._proxy_from_scutil(sample)
        self.assertEqual(env["HTTP_PROXY"], "http://127.0.0.1:7890")
        self.assertEqual(env["HTTPS_PROXY"], "http://127.0.0.1:7890")
        self.assertIn("127.0.0.1", env["NO_PROXY"])

    def test_disabled_or_incomplete_proxy_is_ignored(self):
        self.assertEqual(runs._proxy_from_scutil(""), {})
        self.assertEqual(runs._proxy_from_scutil("<dictionary> { HTTPEnable : 0 }"), {})


class EnvironmentIsolationTests(unittest.TestCase):
    def test_dotenv_discovery_and_loading_are_disabled_before_upstream_import(self):
        find = Mock(side_effect=AssertionError("must not search for host credentials"))
        load = Mock(side_effect=AssertionError("must not load host credentials"))
        dotenv = SimpleNamespace(find_dotenv=find, load_dotenv=load)
        with patch.object(worker.importlib, "import_module", return_value=dotenv) as imported, \
                patch.dict(os.environ, {}, clear=False):
            worker.disable_dotenv_discovery()
            imported.assert_called_once_with("dotenv")
            self.assertEqual(dotenv.find_dotenv(usecwd=True), "")
            self.assertEqual(dotenv.find_dotenv(".env.enterprise", usecwd=True), "")
            self.assertFalse(dotenv.load_dotenv("/fake-host/.env"))
            self.assertEqual(os.environ["PYTHON_DOTENV_DISABLED"], "1")
        find.assert_not_called()
        load.assert_not_called()


class ManagerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.manager = runs.RunManager(runs_dir=self.tmp.name, command=FAKE)

    def test_complete_run_reports_all_roles_and_never_stores_the_key(self):
        run = wait(self.manager, self.manager.create(PROVIDER, "deepseek-chat", "600519.SS", "2026-10-16")["id"])
        self.assertEqual(run["status"], "complete")
        self.assertTrue(all(item["status"] == "done" for item in run["roles"].values()))
        self.assertEqual(run["rating"], "Hold")
        self.assertEqual(run["usage"]["modelCalls"], 12)
        self.assertEqual(run["dataSources"], ["fixture"])
        stored = (Path(self.tmp.name) / run["id"] / "run.json").read_text(encoding="utf-8")
        self.assertNotIn(SECRET, stored)
        self.assertNotIn(SECRET, json.dumps(run, ensure_ascii=False))
        self.assertEqual(self.manager.get(run["id"])["status"], "complete")

    def test_partial_and_failed_runs_are_never_shown_as_complete(self):
        partial = wait(self.manager, self.manager.create(PROVIDER, "m", "PART", "2026-10-16")["id"])
        self.assertEqual(partial["status"], "partial")
        self.assertEqual(sum(r["status"] == "done" for r in partial["roles"].values()), 4)
        self.assertEqual(partial["roles"]["ta-portfolio-manager"]["status"], "missing")
        failed = wait(self.manager, self.manager.create(PROVIDER, "m", "FAIL", "2026-10-16")["id"])
        self.assertEqual((failed["status"], failed["error"]["code"]), ("failed", "AUTH_FAILED"))
        self.assertNotIn(SECRET, json.dumps(failed, ensure_ascii=False))
        self.assertNotIn("errorDetail", runs.public_run(failed))

    def test_only_one_run_at_a_time_and_cancel_stops_the_worker(self):
        run_id = self.manager.create(PROVIDER, "m", "SLOW", "2026-10-16")["id"]
        with self.assertRaises(runs.RunError) as busy:
            self.manager.create(PROVIDER, "m", "AAPL", "2026-10-16")
        self.assertEqual(busy.exception.code, "RUN_BUSY")
        time.sleep(1)
        self.manager.cancel(run_id)
        run = wait(self.manager, run_id)
        self.assertEqual(run["status"], "cancelled")
        self.assertLess(sum(r["status"] == "done" for r in run["roles"].values()), 12)
        with self.assertRaises(runs.RunError):
            self.manager.cancel(run_id)

    def timed_run(self, ticker, seconds):
        with patch.object(runs, "RUN_TIMEOUT", seconds):
            run_id = self.manager.create(PROVIDER, "m", ticker, "2026-10-16")["id"]
        try:
            return wait(self.manager, run_id, timeout=8)
        finally:
            if self.manager.get(run_id)["status"] not in runs.TERMINAL:
                self.manager.cancel(run_id)
                wait(self.manager, run_id)

    def test_silent_worker_times_out_without_waiting_for_an_output_line(self):
        run = self.timed_run("SILENT", 0.5)
        self.assertEqual((run["status"], run["error"]["code"]), ("failed", "TIMEOUT"))
        self.assertEqual(run["usage"]["modelCalls"], 0)
        self.assertFalse(any(role["status"] == "done" for role in run["roles"].values()))
        self.assertNotIn(run["id"], self.manager.children)
        self.assertEqual(self.manager.get(run["id"])["status"], "failed")

    def test_timeout_preserves_already_finished_roles_and_usage(self):
        run = self.timed_run("STALL", 2)
        self.assertEqual((run["status"], run["error"]["code"]), ("partial", "TIMEOUT"))
        self.assertEqual(sum(role["status"] == "done" for role in run["roles"].values()), 1)
        self.assertEqual(run["usage"]["modelCalls"], 1)
        self.assertEqual(run["roles"]["ta-portfolio-manager"]["status"], "skipped")
        self.assertNotIn(SECRET, json.dumps(run, ensure_ascii=False))

    def test_completed_run_closes_its_job_and_pipes_and_ignores_a_late_watchdog(self):
        children = []
        original = runs._Child

        def tracked(*args):
            child = original(*args)
            children.append(child)
            return child

        with patch.object(runs, "_Child", side_effect=tracked):
            run = wait(self.manager, self.manager.create(PROVIDER, "m", "AAPL", "2026-10-16")["id"])
        child = children[0]
        self.assertTrue(child.managed.closed)
        self.assertTrue(child.process.stdin.closed)
        self.assertTrue(child.process.stdout.closed)
        self.assertIsNotNone(child.process.poll())
        self.manager._expire(run["id"], child)
        self.assertEqual(self.manager.get(run["id"])["status"], "complete")
        self.assertNotIn("timeoutRequested", self.manager.get(run["id"]))
        self.assertEqual(run["limits"], {"modelCalls": 60, "outputTokensPerCall": 4096,
                                         "timeoutSeconds": 1800, "sdkRetries": 0,
                                         "totalTokens": 600000})

    def test_earlier_cancel_is_not_replaced_by_a_timeout(self):
        run_id = self.manager.create(PROVIDER, "m", "SLOW", "2026-10-16")["id"]
        self.manager.cancel(run_id)
        self.manager._expire(run_id, self.manager.children.get(run_id))
        run = wait(self.manager, run_id)
        self.assertEqual(run["status"], "cancelled")
        self.assertNotIn("timeoutRequested", run)

    def test_cancel_during_stdin_delivery_does_not_report_a_startup_failure(self):
        entered, release = threading.Event(), threading.Event()

        def blocked_send(_child, _text):
            entered.set()
            release.wait(5)
            raise BrokenPipeError("fixture: cancelled pipe")

        with patch.object(runs._Child, "send", blocked_send):
            run_id = self.manager.create(PROVIDER, "m", "SLOW", "2026-10-16")["id"]
            try:
                self.assertTrue(entered.wait(5))
                self.manager.cancel(run_id)
            finally:
                release.set()
            run = wait(self.manager, run_id)
        self.assertEqual(run["status"], "cancelled")
        self.assertIsNone(run["error"])
        self.assertEqual(run["usage"]["modelCalls"], 0)

    def test_save_failure_is_visible_without_losing_the_in_memory_reports(self):
        with patch.object(self.manager, "_save", side_effect=OSError("fixture storage failure")):
            run = wait(self.manager, self.manager.create(PROVIDER, "m", "AAPL", "2026-10-16")["id"])
        self.assertEqual((run["status"], run["error"]["code"]), ("partial", "SAVE_FAILED"))
        self.assertTrue(all(role["status"] == "done" for role in run["roles"].values()))
        self.assertNotIn("fixture storage failure", run["error"]["message"])

    def test_disabled_analysts_are_left_out_and_do_not_block_completion(self):
        sent = []
        original = runs._Child.send

        def capture(child, text):
            sent.append(json.loads(text))
            return original(child, text)

        with patch.object(runs._Child, "send", capture):
            run = wait(self.manager, self.manager.create(PROVIDER, "m", "AAPL", "2026-10-16",
                                                         analysts=["news", "market", "fundamentals"])["id"])
        self.assertEqual(sent[0]["analysts"], ["market", "news", "fundamentals"], "upstream order, unknown keys dropped")
        self.assertEqual(sent[0]["maxTotalTokens"], runs.MAX_TOTAL_TOKENS)
        self.assertEqual(run["status"], "complete")
        self.assertEqual(run["roles"]["ta-sentiment"], {"status": "disabled"}, "a stray report never revives it")
        self.assertEqual(sum(r["status"] == "done" for r in run["roles"].values()), 11)
        with self.assertRaises(runs.RunError) as none:
            self.manager.create(PROVIDER, "m", "AAPL", "2026-10-16", analysts=["unknown"])
        self.assertEqual(none.exception.code, "LAST_ANALYST")

    def test_trace_and_data_gaps_are_capped_deduplicated_and_scrubbed(self):
        run = wait(self.manager, self.manager.create(PROVIDER, "m", "TRACE", "2026-10-16")["id"])
        self.assertEqual(len(run["trace"]), runs.MAX_TRACE)
        self.assertEqual(run["trace"][0]["kind"], "tool")
        self.assertEqual(len(run["dataGaps"]), 1)
        self.assertNotIn(SECRET, json.dumps(run, ensure_ascii=False))
        self.assertEqual(run["status"], "complete", "gaps are reported, never hidden, but do not fake a failure")

    def test_cumulative_usage_cannot_regress_when_parallel_reports_arrive_out_of_order(self):
        run = wait(self.manager, self.manager.create(PROVIDER, "m", "AAPL", "2026-10-16")["id"])
        self.manager._handle(run["id"], json.dumps({"type": "usage", "modelCalls": 1,
                                                  "inputTokens": True, "outputTokens": 0}), SECRET)
        current = self.manager.get(run["id"])
        self.assertEqual(current["usage"], run["usage"])

    def test_worker_environment_only_carries_allowlisted_variables(self):
        with patch.dict(os.environ, {"OPENAI_API_KEY": "FAKE-SHOULD-NOT-LEAK", "GITHUB_TOKEN": "FAKE-SHOULD-NOT-LEAK"}):
            run = wait(self.manager, self.manager.create(PROVIDER, "m", "ENV", "2026-10-16")["id"])
        self.assertEqual(run["roles"]["ta-fundamentals"]["report"], "ENV:")

    def test_unknown_ids_and_providers_are_rejected(self):
        for bad in ("../../x", "run-123", None):
            with self.subTest(bad=bad), self.assertRaises(runs.RunError):
                self.manager.get(bad)
        with self.assertRaises(runs.RunError) as missing:
            self.manager.get("run-" + "0" * 16)
        self.assertEqual(missing.exception.status, 404)
        with self.assertRaises(runs.RunError):
            self.manager.create({**PROVIDER, "type": "anthropic"}, "m", "AAPL", "2026-10-16")


class CatalogTests(unittest.TestCase):
    def test_full_team_becomes_available_only_when_environment_and_model_are_ready(self):
        ready, missing = {"ready": True}, {"ready": False, "reason": "研究环境未安装"}
        full = lambda **k: agent_catalog.get_entry("teams", "full-research", **k)
        self.assertEqual(full(configured=True, research=ready)["status"], "available")
        self.assertTrue(full(configured=True, research=ready)["selectable"])
        self.assertEqual(full(configured=False, research=ready)["status"], "unconfigured")
        self.assertEqual(full(configured=True, research=missing)["status"], "unadapted")
        self.assertIn("研究环境未安装", full(configured=True, research=missing)["statusReason"])
        member = agent_catalog.get_entry("agents", "ta-trader", configured=True, research=ready)
        self.assertEqual((member["status"], member["selectable"]), ("in_team", False))
        with self.assertRaises(agent_catalog.CatalogError):
            agent_catalog.validate_selection({"executorType": "team", "executorId": "full-research"})


class QuietHandler(server.Handler):
    def log_message(self, *args):
        pass


class HttpTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        for target, name, value in ((server, "AGENT_PROVIDERS", Path(self.tmp.name) / "p.json"),
                                    (server, "RESEARCH_RUNS", runs.RunManager(runs_dir=self.tmp.name, command=FAKE)),
                                    (agent_catalog, "SETTINGS_FILE", Path(self.tmp.name) / "s.json"),
                                    (server.neodata_skill, "CREDENTIAL_FILE", Path(self.tmp.name) / "n.json")):
            patcher = patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.ready = patch.object(runs, "readiness", return_value={"ready": True, "reason": ""})
        self.ready.start()
        self.addCleanup(self.ready.stop)
        server.save_provider({k: v for k, v in PROVIDER.items()} | {"models": ["deepseek-chat"]})
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        self.httpd.daemon_threads = True
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.base = "http://127.0.0.1:%d" % self.httpd.server_port
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)

    def call(self, path, body=None, headers=None):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        request = Request(self.base + path, data=data, headers={"Content-Type": "application/json", **(headers or {})},
                          method="POST" if body is not None else "GET")
        try:
            with urlopen(request, timeout=10) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            try:
                return error.code, json.load(error)
            finally:
                error.close()

    def start(self, **overrides):
        body = {"ticker": "600519", "tradeDate": "2026-10-16", "modelId": "p1:deepseek-chat", "confirmed": True}
        body.update(overrides)
        return self.call(server.RESEARCH_PATH, body)

    def test_run_requires_confirmation_valid_input_and_ready_environment(self):
        self.assertEqual(self.start(confirmed=False)[1]["code"], "CONFIRMATION_REQUIRED")
        self.assertEqual(self.start(ticker="../x")[1]["code"], "INVALID_INPUT")
        self.assertEqual(self.start(tradeDate="2099-01-01")[1]["code"], "INVALID_INPUT")
        self.assertEqual(self.start(modelId="p1:unknown")[1]["code"], "INVALID_MODEL")
        self.assertEqual(self.start(extra=1)[1]["code"], "INVALID_INPUT")
        self.ready.stop()
        with patch.object(runs, "readiness", return_value={"ready": False, "reason": "研究环境未安装"}):
            status, body = self.start()
        self.ready.start()
        self.assertEqual((status, body["code"]), (503, "RESEARCH_NOT_READY"))

    def test_client_cannot_raise_the_server_budget(self):
        for field in ("maxModelCalls", "maxOutputTokens", "timeoutSeconds"):
            with self.subTest(field=field):
                status, body = self.start(**{field: 999999})
                self.assertEqual((status, body["code"]), (400, "INVALID_INPUT"))
        self.assertEqual(server.RESEARCH_RUNS.runs, {})

    def test_started_run_is_polled_without_internal_fields_or_secrets(self):
        status, body = self.start()
        self.assertEqual(status, 202)
        self.assertEqual(body["run"]["ticker"], "600519.SS")
        run = wait(server.RESEARCH_RUNS, body["run"]["id"])
        status, polled = self.call(server.RESEARCH_PATH + "/" + run["id"])
        self.assertEqual((status, polled["run"]["status"]), (200, "complete"))
        raw = json.dumps(polled, ensure_ascii=False)
        self.assertNotIn(SECRET, raw)
        self.assertNotIn("errorDetail", raw)
        self.assertEqual(self.call(server.RESEARCH_PATH + "/run-" + "f" * 16)[0], 404)
        self.assertEqual(self.call(server.RESEARCH_PATH + "/" + run["id"] + "/cancel", {})[0], 409)

    def test_cross_origin_cannot_start_or_cancel_runs(self):
        host = "attacker.example:%d" % self.httpd.server_port
        status, _ = self.call(server.RESEARCH_PATH, {"ticker": "600519", "tradeDate": "2026-10-16",
                                                     "modelId": "p1:deepseek-chat", "confirmed": True},
                              {"Host": host, "Origin": "http://" + host})
        self.assertEqual(status, 403)
        self.assertEqual(server.RESEARCH_RUNS.runs, {})


@unittest.skipUnless(runs.python_path().is_file(), "research environment not installed (python setup_env.py research)")
class NativeGraphTests(unittest.TestCase):
    def test_vendored_tradingagents_graph_runs_all_twelve_roles_offline(self):
        with TemporaryDirectory() as tmp:
            manager = runs.RunManager(runs_dir=tmp)
            run_id = manager.create({**PROVIDER, "type": "custom", "baseUrl": "http://127.0.0.1:9/v1"}, "offline-model",
                                    "600519.SS", "2026-10-16", offline=True)["id"]
            run = wait(manager, run_id, timeout=240)
        self.assertEqual(run["status"], "complete", run.get("error"))
        self.assertTrue(all(r["status"] == "done" and "OFFLINE_FIXTURE_REPORT" in r["report"] for r in run["roles"].values()))
        self.assertEqual(run["rating"], "Hold")
        self.assertEqual(run["usage"]["modelCalls"], 12)
        self.assertEqual(run["tradingAgentsVersion"], "0.7.0")

    def test_native_graph_stops_at_the_confirmed_call_limit(self):
        with TemporaryDirectory() as tmp, patch.object(runs, "MAX_MODEL_CALLS", 3):
            manager = runs.RunManager(runs_dir=tmp)
            run_id = manager.create({**PROVIDER, "type": "custom", "baseUrl": "http://127.0.0.1:9/v1"},
                                    "offline-model", "600519.SS", "2026-10-16", offline=True)["id"]
            run = wait(manager, run_id, timeout=240)
        self.assertIn(run["status"], ("partial", "failed"))
        self.assertEqual(run["error"]["code"], "BUDGET_EXCEEDED")
        self.assertEqual(run["usage"]["modelCalls"], 3)
        self.assertEqual(run["limits"]["modelCalls"], 3)
        self.assertNotIn(SECRET, json.dumps(run, ensure_ascii=False))

    def test_native_graph_ignores_dotenv_files_in_its_working_directory_and_ancestors(self):
        with TemporaryDirectory(dir=ROOT / ".cache", prefix="dotenv-isolation-") as tmp:
            parent = Path(tmp)
            cwd = parent / "project"
            cwd.mkdir()
            # Invalid overrides make an accidental dotenv import fail before any model call.
            (parent / ".env").write_text("TRADINGAGENTS_MAX_TOOL_ROUNDS=not-an-integer\n"
                                         "TYPESAFE_API_KEY=FAKE-KEY-FOR-TESTING-HOST\n", encoding="utf-8")
            (cwd / ".env.enterprise").write_text("TRADINGAGENTS_MAX_DEBATE_ROUNDS=not-an-integer\n",
                                                encoding="utf-8")
            with patch.object(runs, "ROOT", cwd):
                manager = runs.RunManager(runs_dir=parent / "runs")
                run_id = manager.create({**PROVIDER, "type": "custom", "baseUrl": "http://127.0.0.1:9/v1"},
                                        "offline-model", "600519.SS", "2026-10-16", offline=True)["id"]
                run = wait(manager, run_id, timeout=240)
        self.assertEqual(run["status"], "complete", run.get("error"))
        self.assertEqual(run["usage"]["modelCalls"], 12)
        self.assertNotIn("FAKE-KEY-FOR-TESTING-HOST", json.dumps(run, ensure_ascii=False))


if __name__ == "__main__":
    unittest.main()
