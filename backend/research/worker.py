#!/usr/bin/env python3
"""One TradingAgents four-team run, executed in the isolated research environment.

backend/server.py starts this module with .cache/venvs/research's Python
(``-m backend.research.worker``), writes one JSON job to stdin and reads JSON lines
from stdout. The job carries the model API selected in the
workbench; the key only lives in this process's memory/environment and is never echoed.
Every run gets its own working directory, so TradingAgents' results, data cache and
memory log stay out of the user's home directory.
"""

from __future__ import annotations

import importlib
import json
import os
from pathlib import Path
import re
import socket
import sys
import threading
import time
import traceback

from backend.paths import ROOT


VENDOR = ROOT / "vendor" / "TradingAgents"

# Product provider type -> TradingAgents OpenAI-compatible registry name.
PROVIDERS = {"deepseek": "deepseek", "qwen": "qwen-cn", "kimi": "kimi", "glm": "glm-cn", "custom": "openai_compatible"}

# Graph state keys -> catalog role IDs (the 12 roles shown in the workbench).
REPORT_ROLES = (
    ("market_report", "ta-technical"),
    ("sentiment_report", "ta-sentiment"),
    ("news_report", "ta-news"),
    ("fundamentals_report", "ta-fundamentals"),
    ("investment_debate_state.bull_history", "ta-bull"),
    ("investment_debate_state.bear_history", "ta-bear"),
    ("investment_plan", "ta-research-manager"),
    ("trader_investment_plan", "ta-trader"),
    ("risk_debate_state.aggressive_history", "ta-risk-aggressive"),
    ("risk_debate_state.conservative_history", "ta-risk-conservative"),
    ("risk_debate_state.neutral_history", "ta-risk-neutral"),
    ("final_trade_decision", "ta-portfolio-manager"),
)
MAX_REPORT_CHARS = 30000
_OUT = threading.Lock()


def emit(event, secret=""):
    text = json.dumps(event, ensure_ascii=False)
    if secret:
        text = text.replace(secret, "***")
    with _OUT:
        sys.stdout.write(text + "\n")
        sys.stdout.flush()


def lookup(state, dotted):
    value = state
    for part in dotted.split("."):
        if not isinstance(value, dict):
            return ""
        value = value.get(part)
    return value if isinstance(value, str) else ""


def build_config(job, workdir, default_config):
    config = json.loads(json.dumps(default_config))
    provider = PROVIDERS[job["provider"]["type"]]
    config.update({
        "llm_provider": provider, "backend_url": job["provider"]["baseUrl"],
        "deep_think_llm": job["model"], "quick_think_llm": job["model"],
        "quick_think_provider": None, "deep_think_provider": None,
        "quick_think_backend_url": None, "deep_think_backend_url": None,
        "results_dir": str(workdir / "results"), "data_cache_dir": str(workdir / "cache"),
        "memory_log_path": str(workdir / "memory" / "trading_memory.md"),
        "checkpoint_enabled": False, "output_language": "Chinese",
        "max_debate_rounds": 1, "max_risk_discuss_rounds": 1,
        "max_tool_rounds": int(job.get("maxToolRounds", 6)), "llm_max_retries": 0,
        "max_tokens": int(job.get("maxOutputTokens", 4096)),
        "temperature": None, "openai_reasoning_effort": None,
    })
    return provider, config


def make_usage_handler(base_handler, limit, secret, token_limit=0):
    class Usage(base_handler):
        raise_error = True

        def __init__(self):
            self.calls = 0
            self.prompt_tokens = 0
            self.completion_tokens = 0
            self.lock = threading.Lock()

        def on_chat_model_start(self, serialized, messages, **kwargs):
            self._start()

        def on_llm_start(self, serialized, prompts, **kwargs):
            self._start()

        def _start(self):
            with self.lock:
                if self.calls >= limit:
                    raise RuntimeError("MODEL_CALL_LIMIT")
                if token_limit and self.prompt_tokens + self.completion_tokens >= token_limit:
                    raise RuntimeError("TOKEN_LIMIT")
                self.calls += 1
            self.report()

        def on_llm_end(self, response, **kwargs):
            usage = {}
            for generations in getattr(response, "generations", []) or []:
                for generation in generations:
                    meta = getattr(getattr(generation, "message", None), "usage_metadata", None) or {}
                    usage["input"] = usage.get("input", 0) + int(meta.get("input_tokens") or 0)
                    usage["output"] = usage.get("output", 0) + int(meta.get("output_tokens") or 0)
            with self.lock:
                self.prompt_tokens += usage.get("input", 0)
                self.completion_tokens += usage.get("output", 0)
            self.report()

        def report(self):
            emit({"type": "usage", "modelCalls": self.calls, "inputTokens": self.prompt_tokens,
                  "outputTokens": self.completion_tokens, "limit": limit}, secret)

    return Usage()


GAP_PATTERN = re.compile(r"no data|not found|not available|unavailable|error|failed|exception|"
                         r"NO_DISCLOSURE|NO_DATA_AVAILABLE|暂无|没有(?:找到|数据|返回)|未找到|失败|无法|不可用|无数据", re.I)


def make_trace_handler(base_handler, secret):
    """Node and tool timeline plus data-gap detection; never interrupts the run."""
    class Trace(base_handler):
        raise_error = False

        def __init__(self):
            self.started = {}
            self.lock = threading.Lock()

        def on_chain_start(self, serialized, inputs, *, run_id=None, metadata=None, **kwargs):
            node = (metadata or {}).get("langgraph_node")
            # Inner analyst sub-graph steps ("agent", "tools", ...) are covered by tool events.
            if node and kwargs.get("name") == node and node not in ("agent", "tools", "wrap_up", "Memory Log") \
                    and not str(node).startswith("Msg Clear"):
                with self.lock:
                    self.started[run_id] = (node, time.monotonic())

        def on_chain_end(self, outputs, *, run_id=None, **kwargs):
            self._finish_node(run_id, "ok")

        def on_chain_error(self, error, *, run_id=None, **kwargs):
            self._finish_node(run_id, "error")

        def _finish_node(self, run_id, status):
            with self.lock:
                item = self.started.pop(run_id, None)
            if item:
                emit({"type": "trace", "kind": "node", "name": item[0], "status": status,
                      "ms": int((time.monotonic() - item[1]) * 1000)}, secret)

        def on_tool_start(self, serialized, input_str, *, run_id=None, metadata=None, **kwargs):
            name = (serialized or {}).get("name") or kwargs.get("name") or "tool"
            node = (metadata or {}).get("langgraph_node") or ""
            if node in ("agent", "tools") or str(node).startswith("Msg Clear"):
                node = ""
            with self.lock:
                self.started[run_id] = ("tool:" + str(name), time.monotonic(), str(input_str)[:200], str(node)[:80])

        def on_tool_end(self, output, *, run_id=None, **kwargs):
            self._finish_tool(run_id, output, None)

        def on_tool_error(self, error, *, run_id=None, **kwargs):
            self._finish_tool(run_id, "", error)

        def _finish_tool(self, run_id, output, error):
            with self.lock:
                item = self.started.pop(run_id, None)
            if not item:
                return
            name, began, tool_input = item[0][5:], item[1], item[2]
            node = item[3] if len(item) > 3 else ""
            text = str(getattr(output, "content", output) or "")
            event = {"type": "trace", "kind": "tool", "name": name, "status": "error" if error else "ok",
                     "ms": int((time.monotonic() - began) * 1000), "input": tool_input, "outputChars": len(text)}
            if node:
                event["node"] = node
            emit(event, secret)
            head = text[:400]
            if error or len(text.strip()) < 40 or GAP_PATTERN.search(head):
                reason = ("工具调用失败：%s" % type(error).__name__) if error else (
                    "返回为空或内容过少" if len(text.strip()) < 40
                    else "返回内容提示数据缺失或获取失败：" + " ".join(head[:120].split()))
                emit({"type": "gap", "tool": name, "input": tool_input[:160], "reason": reason}, secret)

    return Trace()


def install_offline_fixtures():
    """Test-only: a deterministic local chat model and no outbound data requests."""
    from langchain_core.language_models.chat_models import BaseChatModel
    from langchain_core.messages import AIMessage
    from langchain_core.outputs import ChatGeneration, ChatResult
    import requests

    class OfflineModel(BaseChatModel):
        @property
        def _llm_type(self):
            return "ta-offline-fixture"

        def bind_tools(self, tools, **kwargs):
            return self

        def with_structured_output(self, schema, **kwargs):
            raise NotImplementedError("offline fixture uses free text")

        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            text = ("OFFLINE_FIXTURE_REPORT：离线测试内容，不是投资研究。\n**Rating**: Hold\n"
                    "FINAL TRANSACTION PROPOSAL: **HOLD**")
            message = AIMessage(content=text, usage_metadata={"input_tokens": 10, "output_tokens": 5, "total_tokens": 15})
            return ChatResult(generations=[ChatGeneration(message=message)])

    def blocked(*args, **kwargs):
        raise requests.exceptions.ConnectionError("offline fixture: network disabled")

    def no_socket(*args, **kwargs):
        raise OSError("offline fixture: network disabled")

    requests.Session.request = blocked
    socket.create_connection = no_socket
    socket.socket.connect = no_socket
    try:
        import curl_cffi.requests as curl_requests
        curl_requests.Session.request = blocked
    except ImportError:
        pass

    class Client:
        def __init__(self, callbacks):
            self.callbacks = callbacks

        def get_llm(self):
            return OfflineModel(callbacks=self.callbacks or None)

    import tradingagents.graph.trading_graph as trading_graph
    trading_graph.create_tier_client = lambda config, tier, **extra: Client(extra.get("callbacks"))


def disable_dotenv_discovery():
    # Upstream imports auto-load ancestor .env files, bypassing the worker's env allowlist.
    dotenv = importlib.import_module("dotenv")
    dotenv.find_dotenv = lambda *args, **kwargs: ""
    dotenv.load_dotenv = lambda *args, **kwargs: False
    os.environ["PYTHON_DOTENV_DISABLED"] = "1"


def run(job):
    secret = job["provider"].get("apiKey") or ""
    workdir = Path(job["workdir"]).resolve()
    for name in ("results", "cache", "memory", "home"):
        (workdir / name).mkdir(parents=True, exist_ok=True)
    os.environ["HOME"] = os.environ["USERPROFILE"] = str(workdir / "home")
    disable_dotenv_discovery()
    sys.path.insert(0, str(VENDOR))
    if job.get("offline"):
        install_offline_fixtures()

    from langchain_core.callbacks import BaseCallbackHandler
    import tradingagents
    from tradingagents.agents.rating import run_rating
    from tradingagents.default_config import build_default_config
    from tradingagents.graph.trading_graph import TradingAgentsGraph, _validate_trade_date
    from tradingagents.llm_clients.api_key_env import get_api_key_env

    from backend.data import cn_market, cn_research

    provider, config = build_config(job, workdir, build_default_config())
    trade_date = _validate_trade_date(job["tradeDate"])
    for category in cn_market.install(trade_date, bool(job.get("useNeodata"))):
        config["data_vendors"][category] = "neodata," + config["data_vendors"][category]
    # A-share research must not fall through to SEC EDGAR/Yahoo/FRED for the
    # company and macro tools. Install the China public-data vendor only on the
    # A-share path; non-A-share runs keep their existing vendor chains.
    if cn_market.a_share(job["ticker"]):
        for category in cn_research.install():
            existing = config["data_vendors"].get(category, "default")
            config["data_vendors"][category] = ("neodata,cn_eastmoney" if existing.startswith("neodata,")
                                                else "cn_eastmoney")
    key_env = get_api_key_env(provider)
    if key_env and secret:
        os.environ[key_env] = secret
    usage = make_usage_handler(BaseCallbackHandler, int(job.get("maxModelCalls", 60)), secret,
                               int(job.get("maxTotalTokens", 0)))
    trace = make_trace_handler(BaseCallbackHandler, secret)
    analysts = tuple(key for key in ("market", "social", "news", "fundamentals")
                     if key in (job.get("analysts") or ("market", "social", "news", "fundamentals")))
    emit({"type": "started", "tradingAgentsVersion": tradingagents.__version__, "provider": provider,
          "model": job["model"], "ticker": job["ticker"], "tradeDate": trade_date})
    graph = TradingAgentsGraph(selected_analysts=analysts or ("market", "social", "news", "fundamentals"),
                               config=config, callbacks=[usage])
    state = graph.create_run_state(job["ticker"], trade_date)
    args = graph.propagator.get_graph_args(callbacks=[trace])
    final_state, seen = dict(state), {}
    emit({"type": "stage", "team": "analysts", "status": "running"})
    for _messages, update in graph.stream_run(state, **args):
        if not update:
            continue
        final_state.update(update)
        for key, role in REPORT_ROLES:
            text = lookup(final_state, key).strip()
            if text and seen.get(role) != text:
                seen[role] = text
                emit({"type": "role", "role": role, "status": "done", "report": text[:MAX_REPORT_CHARS]}, secret)
    skipped = {"market": "ta-technical", "social": "ta-sentiment", "news": "ta-news", "fundamentals": "ta-fundamentals"}
    disabled = {role for key, role in skipped.items() if key not in analysts}
    missing = [role for _key, role in REPORT_ROLES if role not in seen and role not in disabled]
    rating = run_rating(final_state)
    emit({"type": "final", "rating": rating, "missingRoles": missing, "dataSources": sorted(set(cn_market.SOURCES))[:30],
          "decision": lookup(final_state, "final_trade_decision")[:MAX_REPORT_CHARS],
          "settings": graph.run_settings()}, secret)
    usage.report()


def main():
    raw = sys.stdin.read(64 * 1024)
    try:
        job = json.loads(raw)
        if not isinstance(job, dict) or job.get("provider", {}).get("type") not in PROVIDERS:
            raise ValueError
        if not re.fullmatch(r"[A-Za-z0-9.\-^=]{1,20}", str(job.get("ticker", ""))):
            raise ValueError
    except (ValueError, AttributeError):
        emit({"type": "error", "code": "INVALID_JOB", "message": "研究任务参数无效"})
        return 2
    secret = job["provider"].get("apiKey") or ""
    started = time.time()
    try:
        run(job)
    except Exception as exc:  # noqa: BLE001 - report a safe category, never the raw provider text.
        text = "".join(traceback.format_exception_only(type(exc), exc))
        code, message = "RUN_FAILED", "研究运行失败：%s" % type(exc).__name__
        if "MODEL_CALL_LIMIT" in text:
            code, message = "BUDGET_EXCEEDED", "已达到本次模型调用上限，研究已停止"
        elif "TOKEN_LIMIT" in text:
            code, message = "BUDGET_EXCEEDED", "已达到本次 Token 用量上限，研究已停止"
        elif re.search(r"\b(401|403)\b|auth|api key|invalid_api_key", text, re.I):
            code, message = "AUTH_FAILED", "模型密钥或权限有误，请检查 AI 配置"
        elif re.search(r"\b429\b|rate limit|quota|insufficient", text, re.I):
            code, message = "RATE_LIMITED", "模型服务限流或额度不足，请稍后再试"
        elif re.search(r"timed? ?out|timeout", text, re.I):
            code, message = "TIMEOUT", "模型或数据服务响应超时"
        elif re.search(r"connect|connection", text, re.I):
            code, message = "PROVIDER_UNAVAILABLE", "无法连接模型或数据服务"
        emit({"type": "error", "code": code, "message": message,
              "detail": text.replace(secret, "***")[:600] if secret else text[:600]}, secret)
        return 1
    emit({"type": "done", "elapsedSeconds": round(time.time() - started, 1)})
    return 0


if __name__ == "__main__":
    sys.exit(main())
