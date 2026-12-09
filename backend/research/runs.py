"""Server-side lifecycle for TradingAgents four-team research runs.

A run is one isolated worker process (`python -m backend.research.worker` in
.cache/venvs/research) with the repository root as its working directory.
The browser only sees validated, credential-free state: per-role status and reports,
usage, the final decision and safe error categories.
"""

from __future__ import annotations

import datetime as dt
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import threading
import time

from backend import paths
from backend.paths import ROOT
from backend.research import overview
from backend.runtime.process import ManagedProcess


RUNS_DIR = ROOT / ".cache" / "research" / "runs"
VENDOR = ROOT / "vendor" / "TradingAgents"
VENV = ROOT / ".cache" / "venvs" / "research"
RUN_ID = re.compile(r"run-[0-9a-f]{16}")
TICKER = re.compile(r"^(?:[0-9]{6}(?:\.(?:SS|SZ|SH))?|[0-9]{4,5}\.HK|[A-Za-z][A-Za-z0-9.\-]{0,11})$")
ROLES = ("ta-fundamentals", "ta-sentiment", "ta-news", "ta-technical", "ta-bull", "ta-bear",
         "ta-research-manager", "ta-trader", "ta-risk-aggressive", "ta-risk-conservative",
         "ta-risk-neutral", "ta-portfolio-manager")
SUPPORTED_PROVIDERS = {"deepseek", "qwen", "kimi", "glm", "custom"}
MAX_MODEL_CALLS = 60
MAX_OUTPUT_TOKENS = 4096
MAX_TOTAL_TOKENS = 600_000
ANALYST_ROLES = {"market": "ta-technical", "social": "ta-sentiment", "news": "ta-news", "fundamentals": "ta-fundamentals"}
MAX_TRACE = 400
MAX_GAPS = 40
RUN_TIMEOUT = 30 * 60
TERMINAL = {"complete", "partial", "failed", "cancelled"}
# Only what the worker needs to start Python and reach the network; no other keys leak in.
ENV_ALLOW = ("SYSTEMROOT", "WINDIR", "COMSPEC", "PATH", "PATHEXT", "TEMP", "TMP", "LOCALAPPDATA", "APPDATA",
             "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
             "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE")


def _proxy_from_scutil(text):
    """Parse macOS `scutil --proxy` into requests/curl-compatible proxy env.

    CLI workers do not inherit the macOS System Settings proxy, and yfinance /
    curl_cffi only honor environment variables.  Keeping this parser pure makes
    the behavior testable without touching the host network configuration.
    """
    values = {}
    for line in str(text or "").splitlines():
        match = re.match(r"\s*([A-Za-z]+)\s*:\s*(.*?)\s*$", line)
        if match:
            values[match.group(1)] = match.group(2)
    env = {}
    http = values.get("HTTPProxy", "")
    https = values.get("HTTPSProxy", "")
    if values.get("HTTPEnable") == "1" and http and values.get("HTTPPort"):
        value = "http://%s:%s" % (http, values["HTTPPort"])
        env.update(HTTP_PROXY=value, http_proxy=value)
    if values.get("HTTPSEnable") == "1" and https and values.get("HTTPSPort"):
        value = "http://%s:%s" % (https, values["HTTPSPort"])
        env.update(HTTPS_PROXY=value, https_proxy=value)
    if env:
        env.update(NO_PROXY="127.0.0.1,localhost,::1", no_proxy="127.0.0.1,localhost,::1")
    return env


def _macos_proxy_env():
    if sys.platform != "darwin":
        return {}
    try:
        result = subprocess.run(["scutil", "--proxy"], capture_output=True, text=True, timeout=3)
    except (OSError, subprocess.TimeoutExpired):
        return {}
    if result.returncode:
        return {}
    return _proxy_from_scutil(result.stdout)


class RunError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def python_path():
    return VENV / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


_READY = {"checked": None, "ready": False, "reason": "正在检查研究环境", "checking": False}
_READY_LOCK = threading.Lock()


def _check():
    python = python_path()
    if not (VENDOR / "tradingagents" / "graph" / "trading_graph.py").is_file():
        return False, "缺少 vendor/TradingAgents 源码"
    if not python.is_file():
        return False, "研究环境未安装：在项目目录运行 python setup_env.py research"
    try:
        result = subprocess.run(
            [str(python), "-c", "import langgraph, langchain_openai, pandas, yfinance, stockstats"],
            cwd=str(ROOT), capture_output=True, timeout=120)
    except (OSError, subprocess.TimeoutExpired):
        return False, "研究环境无法启动：重新运行 python setup_env.py research"
    if result.returncode:
        return False, "研究环境依赖不完整：重新运行 python setup_env.py research"
    return True, ""


def _refresh():
    try:
        ready, reason = _check()
    except Exception:  # noqa: BLE001 - readiness must never take the web server down
        ready, reason = False, "研究环境检查失败"
    with _READY_LOCK:
        _READY.update(checked=time.monotonic(), ready=ready, reason=reason, checking=False)


def readiness(wait=False):
    """Non-blocking cached readiness of the isolated TradingAgents environment (re-checked every 5 min)."""
    with _READY_LOCK:
        stale = _READY["checked"] is None or time.monotonic() - _READY["checked"] > 300
        start = stale and not _READY["checking"]
        if start:
            _READY["checking"] = True
    if start:
        if wait:
            _refresh()
        else:
            threading.Thread(target=_refresh, daemon=True).start()
    with _READY_LOCK:
        return {"ready": _READY["ready"], "reason": _READY["reason"]}


def normalize_ticker(value):
    """A-share codes become Yahoo symbols; others must already be a plain symbol."""
    if not isinstance(value, str) or not TICKER.fullmatch(value.strip().upper()):
        raise RunError(400, "INVALID_INPUT", "股票代码格式不正确：A 股填 6 位代码（如 600519），美股/港股填代码（如 AAPL、0700.HK）")
    ticker = value.strip().upper()
    if re.fullmatch(r"[0-9]{6}", ticker):
        if ticker[:2] in ("60", "68", "90"):
            return ticker + ".SS"
        if ticker[:2] in ("00", "30", "20"):
            return ticker + ".SZ"
        raise RunError(400, "INVALID_INPUT", "暂不支持北交所等代码：TradingAgents 的行情来源不覆盖这类标的")
    return ticker.replace(".SH", ".SS")


def normalize_date(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise RunError(400, "INVALID_INPUT", "研究日期格式应为 YYYY-MM-DD")
    try:
        day = dt.date.fromisoformat(value)
    except ValueError as exc:
        raise RunError(400, "INVALID_INPUT", "研究日期不存在") from exc
    if day > dt.date.today():
        raise RunError(400, "INVALID_INPUT", "研究日期不能晚于今天")
    if day < dt.date(2010, 1, 1):
        raise RunError(400, "INVALID_INPUT", "研究日期不能早于 2010-01-01")
    return value


class RunManager:
    def __init__(self, runs_dir=None, command=None, python=None):
        self.runs_dir = Path(runs_dir or RUNS_DIR)
        self.command = command
        self.python = python
        self.lock = threading.Lock()
        self.runs = {}
        self.children = {}

    # -- public API -------------------------------------------------------------------
    def create(self, provider, model_name, ticker, trade_date, offline=False, use_neodata=False, analysts=None):
        if provider.get("type") not in SUPPORTED_PROVIDERS:
            raise RunError(400, "INVALID_MODEL", "所选模型提供方暂不支持专家团")
        analysts = [key for key in ANALYST_ROLES if key in (analysts or ANALYST_ROLES)]
        if not analysts:
            raise RunError(409, "LAST_ANALYST", "至少需要启用一位分析师")
        disabled = {role for key, role in ANALYST_ROLES.items() if key not in analysts}
        with self.lock:
            if any(run["status"] in ("queued", "running") for run in self.runs.values()):
                raise RunError(409, "RUN_BUSY", "已有一个专家团研究在运行，请等待完成或先取消")
            run_id = "run-" + secrets.token_hex(8)
            now = dt.datetime.now(dt.timezone.utc).isoformat()
            run = {"id": run_id, "status": "queued", "ticker": ticker, "tradeDate": trade_date,
                   "model": "%s:%s" % (provider.get("id"), model_name),
                   "modelName": "%s · %s" % (provider.get("name") or provider.get("id"), model_name),
                   "createdAt": now, "updatedAt": now,
                   "roles": {role: {"status": "disabled" if role in disabled else "pending"} for role in ROLES},
                   "analysts": analysts, "trace": [], "dataGaps": [],
                   "usage": {"modelCalls": 0, "inputTokens": 0, "outputTokens": 0, "limit": MAX_MODEL_CALLS},
                   "limits": {"modelCalls": MAX_MODEL_CALLS, "outputTokensPerCall": MAX_OUTPUT_TOKENS,
                              "timeoutSeconds": RUN_TIMEOUT, "sdkRetries": 0, "totalTokens": MAX_TOTAL_TOKENS},
                   "rating": None, "decision": "", "error": None, "missingRoles": [], "offline": bool(offline),
                   "dataSources": [], "neodata": bool(use_neodata)}
            self.runs[run_id] = run
        workdir = self.runs_dir / run_id
        workdir.mkdir(parents=True, exist_ok=True)
        job = {"runId": run_id, "ticker": ticker, "tradeDate": trade_date, "model": model_name,
               "provider": {"type": provider.get("type"), "baseUrl": provider.get("baseUrl"),
                            "apiKey": provider.get("apiKey") or ""},
               "workdir": str(workdir / "work"), "maxModelCalls": run["limits"]["modelCalls"],
               "maxOutputTokens": run["limits"]["outputTokensPerCall"],
               "maxTotalTokens": run["limits"]["totalTokens"], "analysts": analysts,
               "timeoutSeconds": run["limits"]["timeoutSeconds"], "maxToolRounds": 6,
               "offline": bool(offline), "useNeodata": bool(use_neodata)}
        threading.Thread(target=self._execute, args=(run_id, job), daemon=True).start()
        return self.get(run_id)

    def get(self, run_id):
        if not isinstance(run_id, str) or not RUN_ID.fullmatch(run_id):
            raise RunError(400, "INVALID_INPUT", "研究任务编号不正确")
        with self.lock:
            run = self.runs.get(run_id)
            if run is None:
                stored = self._load(run_id)
                if stored is None:
                    raise RunError(404, "RUN_NOT_FOUND", "未找到该研究任务")
                return stored
            return json.loads(json.dumps(run))

    def cancel(self, run_id):
        self.get(run_id)
        with self.lock:
            run = self.runs.get(run_id)
            if run is None or run["status"] in TERMINAL:
                raise RunError(409, "RUN_FINISHED", "研究任务已经结束")
            if run.get("timeoutRequested"):
                raise RunError(409, "RUN_STOPPING", "研究已达到时限，正在停止，请稍后查看结果")
            run["cancelRequested"] = True
            child = self.children.get(run_id)
        if child is not None:
            child.stop()
        return self.get(run_id)

    # -- worker ------------------------------------------------------------------------
    def _expire(self, run_id, child):
        with self.lock:
            run = self.runs.get(run_id)
            if (run is None or run["status"] in TERMINAL or run.get("cancelRequested")
                    or self.children.get(run_id) is not child):
                return
            run["timeoutRequested"] = True
        # Stop outside the state lock; final status is published only after cleanup.
        child.stop()

    def _execute(self, run_id, job):
        secret = job["provider"]["apiKey"]
        env = {k: os.environ[k] for k in ENV_ALLOW if k in os.environ}
        # A terminal-launched server often has the macOS System Settings proxy
        # active but no HTTP(S)_PROXY env vars.  Research data tools are CLI
        # HTTP clients (yfinance/curl_cffi), so without this fallback they bypass
        # the user's proxy and Yahoo can return 403/429 even though the browser
        # and other terminal commands work.  Shell-provided values always win.
        for key, value in _macos_proxy_env().items():
            env.setdefault(key, value)
        # The worker is started with ``-m``; make the package importable even when a
        # caller (or a test) runs it from another working directory. This is an
        # internal path, not a requirement on the user's PYTHONPATH.
        env.update(PYTHONUTF8="1", PYTHONIOENCODING="utf-8", PYTHONDONTWRITEBYTECODE="1",
                   PYTHONPATH=str(paths.ROOT))
        command = self.command or [str(self.python or python_path()), "-u", "-m", "backend.research.worker"]
        child, watchdog = None, None
        started = time.monotonic()
        try:
            child = _Child(command, ROOT, env)
            with self.lock:
                run = self.runs[run_id]
                self.children[run_id] = child
                run["status"] = "running"
                cancelled = run.get("cancelRequested")
            if cancelled:
                return
            watchdog = threading.Timer(job["timeoutSeconds"], self._expire, args=(run_id, child))
            watchdog.daemon = True
            watchdog.start()
            child.send(json.dumps(job, ensure_ascii=False))
            for line in child.lines():
                self._handle(run_id, line, secret)
            child.wait()
        except OSError:
            with self.lock:
                run = self.runs[run_id]
                if not run.get("cancelRequested") and not run.get("timeoutRequested"):
                    run["error"] = {"code": "RUN_FAILED", "message": "研究进程无法启动，请检查研究环境"}
        finally:
            if watchdog is not None:
                watchdog.cancel()
            if child is not None:
                child.close()
            with self.lock:
                run = self.runs[run_id]
                self.children.pop(run_id, None)
                if run.get("timeoutRequested"):
                    run["error"] = {"code": "TIMEOUT", "message": "研究达到本次时限，进程已停止；已产生的调用仍可能计费"}
                done = sum(1 for item in run["roles"].values() if item["status"] == "done")
                expected = sum(1 for item in run["roles"].values() if item["status"] != "disabled")
                for item in run["roles"].values():
                    if item["status"] not in ("done", "disabled"):
                        item["status"] = "skipped" if run.get("cancelRequested") or run["error"] else "missing"
                if run.get("cancelRequested"):
                    run["status"] = "cancelled"
                elif run["error"]:
                    run["status"] = "failed" if done == 0 else "partial"
                elif done == expected and run.get("finalSeen"):
                    run["status"] = "complete"
                else:
                    run["status"] = "partial" if done else "failed"
                    run["error"] = run["error"] or {"code": "INCOMPLETE", "message": "研究未产出全部角色结果"}
                run["updatedAt"] = dt.datetime.now(dt.timezone.utc).isoformat()
                run["elapsedSeconds"] = round(time.monotonic() - started, 1)
                snapshot = json.loads(json.dumps(run))
                try:
                    # Publish terminal state and its snapshot together to polling readers.
                    self._save(run_id, snapshot)
                except OSError:
                    run["status"] = "partial" if done else "failed"
                    run["error"] = {"code": "SAVE_FAILED", "message": "研究结果保存失败；请保留本次页面，不会自动重新调用模型"}

    def _handle(self, run_id, line, secret):
        try:
            event = json.loads(line)
        except ValueError:
            return
        if not isinstance(event, dict):
            return
        clean = lambda text, limit: (text.replace(secret, "***") if secret else text)[:limit] \
            if isinstance(text, str) else ""
        kind = event.get("type")
        with self.lock:
            run = self.runs[run_id]
            if kind == "role" and event.get("role") in ROLES and run["roles"][event["role"]]["status"] != "disabled":
                run["roles"][event["role"]] = {"status": "done", "report": clean(event.get("report"), 30000),
                                               "at": dt.datetime.now(dt.timezone.utc).isoformat()}
            elif kind == "usage":
                for key in ("modelCalls", "inputTokens", "outputTokens"):
                    if type(event.get(key)) is int and event[key] >= 0:
                        run["usage"][key] = max(run["usage"][key], event[key])
            elif kind == "trace" and len(run["trace"]) < MAX_TRACE:
                item = {"kind": event.get("kind") if event.get("kind") in ("node", "tool") else "node",
                        "name": clean(event.get("name"), 80), "status": "error" if event.get("status") == "error" else "ok",
                        "at": dt.datetime.now(dt.timezone.utc).isoformat()}
                if type(event.get("ms")) is int and event["ms"] >= 0:
                    item["ms"] = event["ms"]
                if event.get("input"):
                    item["input"] = clean(event.get("input"), 200)
                if type(event.get("outputChars")) is int:
                    item["outputChars"] = event["outputChars"]
                if event.get("node"):
                    item["node"] = clean(event.get("node"), 80)
                if item["name"]:
                    run["trace"].append(item)
            elif kind == "gap" and len(run["dataGaps"]) < MAX_GAPS:
                gap = {"tool": clean(event.get("tool"), 80), "input": clean(event.get("input"), 160),
                       "reason": clean(event.get("reason"), 200)}
                if gap["reason"] and gap not in run["dataGaps"]:
                    run["dataGaps"].append(gap)
            elif kind == "started":
                run["tradingAgentsVersion"] = clean(event.get("tradingAgentsVersion"), 20)
            elif kind == "final":
                run["finalSeen"] = True
                rating = event.get("rating")
                run["rating"] = rating if rating in ("Buy", "Overweight", "Hold", "Underweight", "Sell", "REVIEW") else None
                run["decision"] = clean(event.get("decision"), 30000)
                run["missingRoles"] = [r for r in event.get("missingRoles") or [] if r in ROLES]
                run["dataSources"] = [clean(item, 120) for item in (event.get("dataSources") or [])[:30]
                                      if isinstance(item, str)]
                built = overview.build(run)
                if built:
                    built["historicalFallback"] = False
                    run["overview"] = built
            elif kind == "error":
                code = event.get("code") if isinstance(event.get("code"), str) else "RUN_FAILED"
                run["error"] = {"code": re.sub(r"[^A-Z_]", "", code)[:40] or "RUN_FAILED",
                                "message": clean(event.get("message"), 200) or "研究运行失败"}
                run["errorDetail"] = clean(event.get("detail"), 600)
            run["updatedAt"] = dt.datetime.now(dt.timezone.utc).isoformat()

    # -- persistence (credential-free) --------------------------------------------------
    def _save(self, run_id, run):
        path = self.runs_dir / run_id / "run.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_suffix(".tmp")
        temp.write_text(json.dumps(run, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(temp, path)

    def _load(self, run_id):
        try:
            data = json.loads((self.runs_dir / run_id / "run.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return data if isinstance(data, dict) and data.get("id") == run_id else None


def public_run(run):
    """Strip internal-only fields and add a derived overview when old runs lack one."""
    public = {k: v for k, v in run.items() if k not in ("errorDetail", "cancelRequested", "timeoutRequested", "finalSeen")}
    if isinstance(run, dict):
        derived = overview.ensure(run)
        if derived:
            public["overview"] = derived
    return public


class _Child:
    """Worker process with stdin job delivery; ManagedProcess kills the whole tree on stop."""

    def __init__(self, command, cwd, env):
        self.stop_lock = threading.Lock()
        self.managed = ManagedProcess("Research", command, cwd, env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      stderr=subprocess.DEVNULL)
        self.process = self.managed.process

    def send(self, text):
        self.process.stdin.write(text.encode("utf-8"))
        self.process.stdin.close()

    def lines(self):
        for raw in self.process.stdout:
            yield raw.decode("utf-8", "replace").strip()

    def wait(self):
        try:
            self.process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.stop()

    def stop(self):
        with self.stop_lock:
            self.managed.stop()

    def close(self):
        try:
            self.stop()
        finally:
            for stream in (self.process.stdin, self.process.stdout):
                if stream is not None and not stream.closed:
                    stream.close()
