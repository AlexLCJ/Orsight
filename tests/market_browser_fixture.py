"""Isolated browser fixture: fake provider, fake answer, no external requests."""

import json
import os
from pathlib import Path
from http.server import ThreadingHTTPServer
from unittest.mock import patch

import sys

import agent_catalog
import neodata_skill
import research_runs
import server


CALLS = []
NEODATA_CALLS = []


class BrowserRunManager(research_runs.RunManager):
    def create(self, provider, model_name, ticker, trade_date, **kwargs):
        if ticker == "STALL":
            with patch.object(research_runs, "RUN_TIMEOUT", 2):
                return super().create(provider, model_name, ticker, trade_date, **kwargs)
        return super().create(provider, model_name, ticker, trade_date, **kwargs)


def mock_answer(provider, model, message, session_id, reasoning_effort="", history=None):
    CALLS.append({"executor": "default-assistant", "model": model, "prompt": message[:300]})
    if "FAIL_PLEASE" in message:
        raise server.PiResponseError(502, "PROVIDER_UNAVAILABLE", "fixture failure")
    return {"sessionId": session_id, "status": "complete", "type": "report",
            "model": provider["id"] + ":" + model,
            "report": {"summary": "Browser test fixture only",
                       "detail": "MOCK_BROWSER_ANSWER: automated test fixture, not real investment research.",
                       "sources": [{"title": "Local browser test fixture", "type": "model"}]}}


def mock_neodata(question, token):
    NEODATA_CALLS.append(question)
    return {"code": "200", "suc": True, "data": {
        "apiData": {"entity": [{"name": "600519.SH", "code": "Fixture Moutai"}],
                    "apiRecall": [{"desc": "Fixture quote", "content": "MOCK_NEODATA_QUOTE price=1"}]},
        "docData": {"docRecall": []}}}


FIXTURE_STOCKS = [{"code": "600519", "name": "贵州茅台", "exchange": "上海", "price": 1, "pct": 0},
                  {"code": "601318", "name": "中国平安", "exchange": "上海", "price": 1, "pct": 0},
                  {"code": "000001", "name": "平安银行", "exchange": "深圳", "price": 1, "pct": 0}]


def fixture_resolve(text, limit=8):
    found = [s for s in FIXTURE_STOCKS if s["code"] in text or s["name"] in text]
    if not found and "平安" in text:
        found = [s for s in FIXTURE_STOCKS if "平安" in s["name"]]
    return {"retrievedAt": "2026-10-21T00:00:00+00:00", "stocks": FIXTURE_STOCKS}, found[:limit]


class FixtureHandler(server.Handler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == "/api/test/calls":
            return self.send_json(200, {"calls": len(CALLS), "neodataCalls": len(NEODATA_CALLS), "mock": True,
                                        "lastPrompt": CALLS and CALLS[-1].get("prompt", "")})
        return super().do_GET()


def main():
    directory = Path(os.environ["TA_BROWSER_FIXTURE_DIR"]).resolve()
    if not directory.is_relative_to(server.ROOT / ".cache") or not directory.is_dir():
        raise ValueError("Browser fixture requires its own project cache directory")
    server.AGENT_PROVIDERS = directory / "providers.json"
    server.save_provider({"id": "browser-fixture", "type": "custom", "name": "Browser Mock",
                          "baseUrl": "http://127.0.0.1:1/v1", "models": ["mock-browser"],
                          "apiKey": "FAKE-KEY-FOR-TESTING-BROWSER-ONLY"})
    agent_catalog.SETTINGS_FILE = directory / "capabilities.json"
    neodata_skill.CREDENTIAL_FILE = directory / "neodata.json"
    neodata_skill._post = mock_neodata
    research_runs.readiness = lambda wait=False: {"ready": True, "reason": ""}
    # Keep conversations and imports inside the fixture directory; the quote tool stays offline.
    server.SESSIONS = server.agent_sessions.SessionStore(directory / "sessions")
    server.agent_skills.IMPORT_DIR = directory / "imported"
    server.market_quote_block = lambda question: (None, None)
    server.resolve_stocks = fixture_resolve
    server.RESEARCH_RUNS = BrowserRunManager(
        runs_dir=directory / "runs",
        command=[sys.executable, "-u", str(server.ROOT / "tests" / "fake_research_worker.py")])
    server.agent_runtime_ready = lambda: True
    server.forward_agent_message = mock_answer
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), FixtureHandler)
    httpd.daemon_threads = True
    print(json.dumps({"port": httpd.server_port, "mock": True}), flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
