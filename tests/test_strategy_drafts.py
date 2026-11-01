"""Assistant strategy drafts: structured parameters, versioning and real-backtest handoff."""

import datetime as dt
import json
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend import server
from backend.assistant import sessions as agent_sessions
from backend.backtest import drafts as strategy_drafts
from backend.backtest import jobs as backtest_jobs

ROOT = Path(__file__).resolve().parent
BARS = []


def make_bars():
    bars, day, price, index = [], dt.date(2021, 6, 1), 100.0, 0
    while day <= dt.date(2024, 4, 1):
        if day.weekday() < 5:
            if index % 120 < 60:
                price -= 0.45
            else:
                price += 0.9
            bars.append({"date": day.isoformat(), "open": round(price * 0.998, 2),
                         "close": round(price, 2), "high": round(price * 1.01, 2),
                         "low": round(price * 0.99, 2), "volume": 12000.0})
            index += 1
        day += dt.timedelta(days=1)
    return bars


BARS.extend(make_bars())
COMPLETE = {"code": "600519", "start": "2022-07-01", "end": "2023-12-29",
            "fast": 5, "slow": 20, "capital": 1000000, "commissionBps": 3,
            "stampDutyBps": 5, "slippageBps": 2}
DRAFT_ID = "sd_0123456789ab"
JOB_ID = "bt_0123456789ab"


def fake_job(calls, job_id=JOB_ID):
    def create_job(params, client_request_id, confirmation):
        calls.append({"params": dict(params), "clientRequestId": client_request_id,
                      "confirmation": dict(confirmation)})
        return {"jobId": job_id, "state": "queued"}
    return create_job


class ParseTests(unittest.TestCase):
    def test_a_complete_sentence_yields_supported_parameters(self):
        parsed = strategy_drafts.parse_message("用 600519 的 MA5/20 回测 2022-07-01 到 2023-12-29")
        self.assertEqual(parsed["params"], {"code": "600519", "fast": 5, "slow": 20,
                                            "start": "2022-07-01", "end": "2023-12-29"})
        self.assertEqual(parsed["unsupported"], [])

    def test_chinese_dates_and_day_average_phrases(self):
        parsed = strategy_drafts.parse_message("用600519的5日和20日均线，回测2022年7月1日到2023年12月29日")
        self.assertEqual(parsed["params"]["start"], "2022-07-01")
        self.assertEqual(parsed["params"]["end"], "2023-12-29")
        self.assertEqual((parsed["params"]["fast"], parsed["params"]["slow"]), (5, 20))

    def test_year_range_is_accepted_when_no_full_dates_are_given(self):
        parsed = strategy_drafts.parse_message("用 600519 的 MA5/20 回测 2022 到 2023 年")
        self.assertEqual((parsed["params"]["start"], parsed["params"]["end"]), ("2022-01-01", "2023-12-31"))

    def test_unsupported_rules_are_named_not_silently_dropped(self):
        parsed = strategy_drafts.parse_message("用600519的MACD金叉回测2022-01-01到2023-01-01")
        self.assertIn("MACD 指标", parsed["unsupported"])
        parsed = strategy_drafts.parse_message("用600519回测，要求PE低于20并加止损")
        self.assertIn("估值/财务指标（PE/PB/ROE/EPS）", parsed["unsupported"])
        self.assertIn("止盈止损规则", parsed["unsupported"])

    def test_benchmark_is_extracted_and_other_indexes_are_reported_unsupported(self):
        parsed = strategy_drafts.parse_message(
            "用 600519 的 MA5/20 回测 2022-07-01 到 2023-12-29，对比沪深300")
        self.assertEqual(parsed["params"]["benchmark"], "csi300")
        self.assertEqual(parsed["unsupported"], [])
        other = strategy_drafts.parse_message("用600519的MA5/20回测2022-01-01到2023-01-01，对比中证500")
        self.assertIn("其他指数基准（当前仅沪深300）", other["unsupported"])

    def test_definition_questions_and_result_questions_are_not_strategy_requests(self):
        self.assertFalse(strategy_drafts.is_strategy_request("回测是什么意思？"))
        self.assertFalse(strategy_drafts.is_strategy_request("这次回测为什么亏损？"))
        self.assertTrue(strategy_drafts.is_strategy_request("用600519的MA5/20回测一下"))
        self.assertTrue(strategy_drafts.is_result_question("这次为什么亏损"))


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = strategy_drafts.DraftStore(Path(self.tmp.name) / "drafts")
        self.jobs = []

    def create(self, session="sess-test", message="用 600519 的 MA5/20 回测 2022-07-01 到 2023-12-29"):
        return self.store.create(session, {"message": message})

    def test_complete_draft_applies_editable_defaults_and_requires_no_model_call(self):
        draft = self.create()
        self.assertEqual(draft["status"], "ready")
        self.assertEqual(draft["version"], 1)
        self.assertEqual(draft["missing"], [])
        self.assertEqual(draft["params"]["capital"], 1000000.0)
        self.assertIn("capital", draft["defaults"])
        self.assertTrue(draft["canConfirm"])
        self.assertEqual(draft["sessionId"], "sess-test")
        self.assertIn("确认后才会创建真实回测任务", draft["message"])

    def test_missing_parameters_are_filled_in_the_same_draft(self):
        first = self.create(message="用 600519 的均线策略回测一下")
        self.assertEqual(first["status"], "collecting")
        self.assertEqual(set(first["missing"]), {"start", "end", "fast", "slow"})
        self.assertFalse(first["canConfirm"])
        second = self.store.create("sess-test", {"message": "2022-07-01 到 2023-12-29，快线5慢线20"})
        self.assertEqual(second["draftId"], first["draftId"], "the follow-up must fill the same draft")
        self.assertEqual(second["status"], "ready")
        self.assertEqual(second["version"], 2)
        self.assertEqual(self.store.list("sess-test")[0]["draftId"], first["draftId"])

    def test_unrelated_questions_do_not_create_or_rewrite_a_draft(self):
        self.assertEqual(self.store.list("sess-other"), [])
        with self.assertRaises(strategy_drafts.DraftError):
            self.store.list("bad session")

    def test_unsupported_rule_is_not_turned_into_default_ma(self):
        draft = self.create(message="用600519的MACD金叉回测2022-01-01到2023-01-01")
        self.assertEqual(draft["status"], "unsupported")
        self.assertIn("MACD 指标", draft["unsupported"])
        self.assertFalse(draft["canConfirm"])
        self.assertIn("没有把它改成默认均线", draft["message"])
        with self.assertRaises(strategy_drafts.DraftError) as caught:
            self.store.confirm(draft["draftId"], {"confirmed": True, "version": draft["version"],
                                                  "params": draft["params"]}, fake_job(self.jobs))
        self.assertEqual(caught.exception.status, 400)
        self.assertEqual(self.jobs, [])

    def test_invalid_parameters_are_reported_and_can_be_corrected(self):
        draft = self.create(message="用600519的MA30/10回测2022-07-01到2023-12-29")
        self.assertEqual(draft["status"], "invalid")
        self.assertIn("快线周期必须小于慢线周期", "；".join(draft["issues"]))
        fixed = self.store.create("sess-test", {"draftId": draft["draftId"],
                                               "params": {"fast": 10, "slow": 30}})
        self.assertEqual(fixed["status"], "ready")
        self.assertEqual(fixed["version"], 2)

    def test_confirmation_binds_version_and_digest_and_repeats_reuse_the_same_job(self):
        draft = self.create()
        first = self.store.confirm(draft["draftId"], {"confirmed": True, "version": 1,
                                                      "params": draft["params"]}, fake_job(self.jobs))
        self.assertFalse(first["reused"])
        self.assertEqual(first["draft"]["status"], "confirmed")
        self.assertEqual(first["jobId"], JOB_ID)
        self.assertEqual(first["confirmation"]["version"], 1)
        self.assertEqual(first["confirmation"]["paramsDigest"], draft["paramsDigest"])
        self.assertEqual(len(self.jobs), 1)
        second = self.store.confirm(draft["draftId"], {"confirmed": True, "version": 1,
                                                       "params": draft["params"]}, fake_job(self.jobs))
        self.assertTrue(second["reused"])
        self.assertEqual(second["jobId"], JOB_ID)
        self.assertEqual(len(self.jobs), 1, "repeating the same confirmation must not create a second job")
        with self.assertRaises(strategy_drafts.DraftError) as caught:
            self.store.confirm(draft["draftId"], {"confirmed": False, "version": 1,
                                                  "params": draft["params"]}, fake_job(self.jobs))
        self.assertEqual(caught.exception.code, "CONFIRMATION_REQUIRED")

    def test_editing_after_confirmation_bumps_the_version_and_creates_a_new_job(self):
        draft = self.create()
        self.store.confirm(draft["draftId"], {"confirmed": True, "version": 1,
                                              "params": draft["params"]}, fake_job(self.jobs))
        edited = dict(draft["params"], slow=30)
        updated = self.store.create("sess-test", {"draftId": draft["draftId"], "params": edited})
        self.assertEqual(updated["version"], 2)
        self.assertEqual(updated["status"], "ready")
        self.assertIsNone(updated["confirmation"])
        self.assertEqual(updated["jobId"], JOB_ID, "the earlier result stays reachable")
        with self.assertRaises(strategy_drafts.DraftError) as caught:
            self.store.confirm(draft["draftId"], {"confirmed": True, "version": 1,
                                                  "params": edited}, fake_job(self.jobs))
        self.assertEqual(caught.exception.status, 409)
        self.assertEqual(caught.exception.code, "DRAFT_VERSION_CONFLICT")
        confirmed = self.store.confirm(draft["draftId"], {"confirmed": True, "version": 2,
                                                          "params": edited}, fake_job(self.jobs, job_id="bt_0123456789cd"))
        self.assertFalse(confirmed["reused"])
        self.assertEqual(confirmed["jobId"], "bt_0123456789cd")
        self.assertEqual(len(self.jobs), 2)

    def test_invalid_edit_on_confirm_does_not_consume_a_version(self):
        draft = self.create()
        broken = dict(draft["params"], fast=30, slow=10)
        with self.assertRaises(strategy_drafts.DraftError) as caught:
            self.store.confirm(draft["draftId"], {"confirmed": True, "version": 1,
                                                  "params": broken}, fake_job(self.jobs))
        self.assertEqual(caught.exception.code, "DRAFT_INVALID")
        self.assertEqual(self.jobs, [])
        stored = self.store.get(draft["draftId"])
        self.assertEqual(stored["version"], 1, "a rejected edit must not make the card stale")
        fixed = dict(stored["params"], fast=10, slow=30)
        result = self.store.confirm(draft["draftId"], {"confirmed": True, "version": 1,
                                                       "params": fixed}, fake_job(self.jobs))
        self.assertFalse(result["reused"])
        self.assertEqual(result["job"]["jobId"], JOB_ID)

    def test_reopen_while_keeping_the_same_parameters_does_not_duplicate_the_job(self):
        draft = self.create()
        first = self.store.confirm(draft["draftId"], {"confirmed": True, "version": 1,
                                                      "params": draft["params"]}, fake_job(self.jobs))
        reopened = self.store.create("sess-test", {"draftId": draft["draftId"],
                                                   "params": draft["params"], "reopen": True})
        self.assertEqual(reopened["status"], "ready")
        self.assertTrue(reopened["canConfirm"])
        again = self.store.confirm(draft["draftId"], {"confirmed": True, "version": reopened["version"],
                                                      "params": draft["params"]}, fake_job(self.jobs))
        self.assertTrue(again["reused"])
        self.assertEqual(again["jobId"], first["jobId"])
        self.assertEqual(len(self.jobs), 1)

    def test_benchmark_change_bumps_version_invalidates_confirmation_and_reaches_the_job(self):
        draft = self.create(message="用 600519 的 MA5/20 回测 2022-07-01 到 2023-12-29，对比沪深300")
        self.assertEqual(draft["params"]["benchmark"], "csi300")
        self.assertEqual(draft["benchmark"]["name"], "沪深300")
        self.assertEqual(draft["benchmarkOptions"][0]["id"], "csi300")
        self.assertIn("对比基准 沪深300", draft["message"])
        self.store.confirm(draft["draftId"], {"confirmed": True, "version": draft["version"],
                                              "params": draft["params"]}, fake_job(self.jobs))
        self.assertEqual(self.jobs[0]["params"]["benchmark"], "csi300")
        cleared = self.store.create("sess-test", {"draftId": draft["draftId"], "params": {"benchmark": ""}})
        self.assertEqual(cleared["version"], 2)
        self.assertNotIn("benchmark", cleared["params"])
        self.assertIsNone(cleared["confirmation"])
        self.assertNotIn("沪深300", cleared["message"])
        self.store.confirm(draft["draftId"], {"confirmed": True, "version": cleared["version"],
                                              "params": cleared["params"]}, fake_job(self.jobs, "bt_0123456789cd"))
        self.assertNotIn("benchmark", self.jobs[1]["params"])

    def test_session_owner_cannot_be_changed(self):
        draft = self.create("sess-one")
        with self.assertRaises(strategy_drafts.DraftError) as caught:
            self.store.create("sess-two", {"draftId": draft["draftId"], "params": {"fast": 10}})
        self.assertEqual(caught.exception.status, 409)
        self.assertEqual(caught.exception.code, "DRAFT_SESSION_MISMATCH")

    def test_job_source_records_the_confirmed_draft_version(self):
        draft = self.store.create("sess-test", {
            "message": "", "params": {"fast": 5, "slow": 20},
            "source": {"kind": "strategy", "strategyId": "st_5", "strategyVersion": "2026-10-29",
                       "strategyName": "均线金叉（MA5/20）"}})
        completed = self.store.create("sess-test", {"draftId": draft["draftId"], "message": "用600519回测2022-07-01到2023-12-29"})
        captured = []
        self.store.confirm(completed["draftId"], {"confirmed": True, "version": completed["version"],
                                                  "params": completed["params"]}, fake_job(captured))
        confirmation = captured[0]["confirmation"]
        self.assertEqual(confirmation["source"]["strategyId"], "st_5")
        self.assertEqual(confirmation["source"]["strategyName"], "均线金叉（MA5/20）")
        self.assertEqual(confirmation["version"], completed["version"])


class JobSourceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def test_source_is_stored_with_the_job_and_unknown_fields_fail_closed(self):
        store = backtest_jobs.Store(Path(self.tmp.name), fetcher=lambda code, start, end: BARS,
                                    runner=lambda job_id: None)
        payload = dict(COMPLETE, clientRequestId="unittest-draft-0001",
                       source={"kind": "assistant-draft", "draftId": DRAFT_ID, "draftVersion": 2,
                               "confirmationId": "cf_0123456789ab", "sessionId": "sess-test"})
        job = store.create(payload)
        self.assertEqual(job["source"]["draftId"], DRAFT_ID)
        request = json.loads((store.job_dir(job["jobId"]) / "request.json").read_text(encoding="utf-8"))
        self.assertEqual(request["source"]["draftVersion"], 2)
        with self.assertRaises(backtest_jobs.JobError) as caught:
            store.create(dict(COMPLETE, clientRequestId="unittest-draft-0002",
                              source={"kind": "assistant-draft", "python": "run me"}))
        self.assertEqual(caught.exception.status, 400)


class QuietHandler(server.Handler):
    def log_message(self, *args):
        pass


class AssistantHandoffHttpTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.providers = root / "providers.json"
        self.providers.write_text(json.dumps([{
            "id": "deepseek", "type": "deepseek", "name": "DeepSeek",
            "baseUrl": "https://api.deepseek.com", "models": ["deepseek-chat"],
            "apiKey": "sk-unittest",
        }]), encoding="utf-8")
        self.store = backtest_jobs.Store(
            root / "backtests", fetcher=lambda code, start, end: BARS, runner=lambda job_id: None,
            benchmark_fetcher=lambda benchmark_id, start, end: [
                {"date": bar["date"], "close": 1000.0 + index * 2}
                for index, bar in enumerate(BARS)])
        self.prompts = []
        self.patches = [
            patch.object(server, "AGENT_PROVIDERS", self.providers),
            patch.object(server, "SESSIONS", agent_sessions.SessionStore(root / "sessions")),
            patch.object(server, "DRAFTS", strategy_drafts.DraftStore(root / "drafts")),
            patch.object(server, "BACKTESTS", self.store),
            patch.object(server, "LAB_DEMO", None),
            patch.object(server, "forward_agent_message", side_effect=self.forward),
        ]
        for item in self.patches:
            item.start()
            self.addCleanup(item.stop)
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        self.httpd.daemon_threads = True
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.base = "http://127.0.0.1:%d" % self.httpd.server_port
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)

    def forward(self, provider, model_name, message, session_id, reasoning_effort="", history=None, on_delta=None):
        self.prompts.append(message)
        return {"sessionId": session_id, "status": "complete", "type": "report",
                "report": {"summary": "解释", "detail": "本次亏损主要来自区间内的回撤。", "sources": []},
                "model": "DeepSeek:deepseek-chat"}

    def request(self, path, method="GET", body=None, headers=None):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        request_headers = {"Content-Type": "application/json", "Accept": "application/x-ndjson",
                           **(headers or {})}
        try:
            with urlopen(Request(self.base + path, data=data, headers=request_headers, method=method),
                         timeout=20) as response:
                return response.status, response.read().decode("utf-8")
        except HTTPError as error:
            try:
                return error.code, error.read().decode("utf-8")
            finally:
                error.close()

    def events(self, raw):
        return [json.loads(line) for line in raw.strip().splitlines() if line.strip()]

    def result_of(self, raw):
        results = [event["data"] for event in self.events(raw) if event.get("type") == "result"]
        self.assertEqual(len(results), 1, raw[:400])
        return results[0]

    def json_at(self, path, method="GET", body=None):
        status, raw = self.request(path, method, body)
        try:
            return status, json.loads(raw)
        except ValueError:
            return status, {"raw": raw}

    def create_draft(self, message="用 600519 的 MA5/20 回测 2022-07-01 到 2023-12-29", session_id=None):
        body = {"message": message, "modelId": "deepseek:deepseek-chat"}
        if session_id:
            body["sessionId"] = session_id
        status, raw = self.request("/api/agent/message", "POST", body)
        self.assertEqual(status, 200, raw[:400])
        return self.result_of(raw)

    def confirm(self, draft, params=None):
        return self.json_at("/api/agent/strategy/drafts/%s/confirm" % draft["draftId"], "POST",
                            {"confirmed": True, "version": draft["version"],
                             "params": params or draft["params"]})

    def test_chat_creates_a_structured_draft_without_calling_the_model(self):
        result = self.create_draft()
        draft = result["strategyDraft"]
        self.assertEqual(result["sessionId"], draft["sessionId"])
        self.assertEqual(draft["status"], "ready")
        self.assertEqual(draft["params"]["code"], "600519")
        self.assertEqual(draft["params"]["fast"], 5)
        self.assertEqual(draft["params"]["slow"], 20)
        self.assertEqual(self.prompts, [], "a strategy draft must not spend a model call")
        self.assertIn("确认后才会创建真实回测任务", result["report"]["detail"])

        # The same conversation can be restored after a refresh, including its draft.
        status, body = self.json_at("/api/agent/sessions/" + result["sessionId"])
        self.assertEqual(status, 200)
        self.assertEqual([item["draftId"] for item in body["drafts"]], [draft["draftId"]])
        assistant = body["session"]["messages"][-1]
        self.assertEqual(assistant["draftId"], draft["draftId"])

    def test_confirm_creates_one_real_job_and_repeats_reuse_it(self):
        draft = self.create_draft()["strategyDraft"]
        status, body = self.confirm(draft)
        self.assertEqual(status, 200, body)
        job = body["job"]
        self.assertEqual(body["draft"]["status"], "confirmed")
        self.assertEqual(job["source"]["draftId"], draft["draftId"])
        self.assertEqual(job["source"]["draftVersion"], 1)
        self.assertEqual(job["source"]["sessionId"], draft["sessionId"])
        self.assertEqual(job["state"], "queued")
        self.store._run(job["jobId"])
        status, again = self.confirm(body["draft"])
        self.assertEqual(status, 200, again)
        self.assertTrue(again["reused"])
        self.assertEqual(again["job"]["jobId"], job["jobId"])
        self.assertEqual(len(list((Path(self.tmp.name) / "backtests").glob("bt_*"))), 1)
        self.assertEqual(again["job"]["state"], "succeeded")
        self.assertEqual(again["draft"]["status"], "confirmed")

    def test_editing_parameters_requires_a_new_confirmation(self):
        draft = self.create_draft()["strategyDraft"]
        status, body = self.confirm(draft)
        self.assertEqual(status, 200)
        edited = dict(draft["params"], slow=30)
        status, body2 = self.confirm(body["draft"], edited)
        self.assertEqual(status, 200, body2)
        self.assertEqual(body2["draft"]["version"], 2)
        self.assertNotEqual(body2["job"]["jobId"], body["job"]["jobId"])
        status, stale = self.confirm(body["draft"], edited)
        self.assertEqual(status, 409)
        self.assertEqual(stale["code"], "DRAFT_VERSION_CONFLICT")

    def test_missing_parameters_and_unsupported_rules_are_explained_in_the_same_draft(self):
        result = self.create_draft("用 600519 的均线回测")
        draft = result["strategyDraft"]
        self.assertEqual(draft["status"], "collecting")
        self.assertIn("start", draft["missing"])
        result = self.create_draft("2022-07-01 到 2023-12-29，快线5慢线20", draft["sessionId"])
        self.assertEqual(result["strategyDraft"]["draftId"], draft["draftId"])
        self.assertEqual(result["strategyDraft"]["status"], "ready")
        self.assertEqual(self.prompts, [])

        result = self.create_draft("用600519的MACD金叉回测2022-01-01到2023-01-01")
        unsupported = result["strategyDraft"]
        self.assertEqual(unsupported["status"], "unsupported")
        self.assertIn("MACD 指标", unsupported["unsupported"])
        status, body = self.confirm(unsupported)
        self.assertEqual(status, 400)
        self.assertEqual(body["code"], "DRAFT_UNSUPPORTED")

    def test_a_result_question_explains_the_saved_job_numbers(self):
        draft = self.create_draft()["strategyDraft"]
        status, body = self.confirm(draft)
        job_id = body["job"]["jobId"]
        self.store._run(job_id)
        status, raw = self.request("/api/agent/message", "POST", {
            "message": "这次为什么亏损？", "modelId": "deepseek:deepseek-chat",
            "sessionId": draft["sessionId"], "contextBacktestId": job_id,
            "clientMessageId": "msg-unittest-0001",
        })
        self.assertEqual(status, 200, raw[:400])
        self.result_of(raw)
        prompt = self.prompts[-1]
        self.assertIn("总收益", prompt)
        self.assertIn("交易明细", prompt)
        self.assertIn("不得改写程序计算的指标", prompt)
        self.assertIn(job_id, prompt)

        # Without an explicit id, a result question re-uses the session's confirmed job.
        status, raw = self.request("/api/agent/message", "POST", {
            "message": "这次回测为什么亏损？", "modelId": "deepseek:deepseek-chat",
            "sessionId": draft["sessionId"], "clientMessageId": "msg-unittest-0002",
        })
        self.assertEqual(status, 200, raw[:400])
        self.assertEqual(len(self.prompts), 2)
        self.assertIn("总收益", self.prompts[-1])

    def test_index_benchmark_flows_from_chat_draft_to_job_and_follow_up(self):
        result = self.create_draft(
            "用 600519 的 MA5/20 回测 2022-07-01 到 2023-12-29，对比沪深300")
        draft = result["strategyDraft"]
        self.assertEqual(draft["params"]["benchmark"], "csi300")
        self.assertEqual(draft["benchmark"]["name"], "沪深300")
        status, body = self.confirm(draft)
        self.assertEqual(status, 200, body)
        job_id = body["job"]["jobId"]
        self.assertEqual(body["job"]["source"]["draftId"], draft["draftId"])
        self.store._run(job_id)
        status, raw = self.request("/api/agent/message", "POST", {
            "message": "这次为什么亏损？", "modelId": "deepseek:deepseek-chat",
            "sessionId": draft["sessionId"], "contextBacktestId": job_id,
            "clientMessageId": "msg-unittest-index-0001",
        })
        self.assertEqual(status, 200, raw[:400])
        prompt = self.prompts[-1]
        self.assertIn("指数基准：沪深300", prompt)
        self.assertIn("策略相对指数收益差", prompt)
        self.assertIn("个百分点", prompt)
        self.assertIn("不是风险调整后的 alpha", prompt)

    def test_cross_origin_writes_are_rejected(self):
        status, body = self.json_at("/api/agent/strategy/drafts", "POST",
                                    {"message": "用 600519 的 MA5/20 回测 2022-07-01 到 2023-12-29"})
        self.assertIn(status, (201,))
        status, raw = self.request("/api/agent/strategy/drafts/%s/confirm" % body["draft"]["draftId"],
                                   "POST", {"confirmed": True, "version": 1,
                                            "params": {"code": "600519", "start": "2022-07-01",
                                                       "end": "2023-12-29", "fast": 5, "slow": 20,
                                                       "capital": 1000000, "commissionBps": 3,
                                                       "stampDutyBps": 5, "slippageBps": 2}},
                                   {"Origin": "http://evil.example"})
        self.assertEqual(status, 403)


if __name__ == "__main__":
    unittest.main()
