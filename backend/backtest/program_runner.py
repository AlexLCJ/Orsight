"""Execute one saved strategy source version outside the web process and write a ledger.

This file is the *child* side of the controlled execution boundary. It is launched by
``backend/runtime/execution.py`` from ``backend/backtest/jobs.py`` as::

    python -I -B backend/backtest/program_runner.py <job-dir>/workbench/run.json

It never runs inside the web process. Its inputs are frozen files in the job directory
(saved source, daily snapshot, optional benchmark snapshot, normalized params); its
outputs are ``workbench/ledger.json`` (success) or ``workbench/error.json`` (failures).

Boundary statement (honest, see also the workbench status API):

* user source is validated again (compile + AST allow-list) and then executed with a
  reduced ``__builtins__`` mapping; file/network/process/dynamic-exec imports and calls
  are rejected both statically and by the reduced builtins;
* the process runs in its own session/process group with a sanitised environment (no
  API keys), cwd = the job directory, and parent-enforced timeout/cancellation plus
  POSIX CPU/address-space/file-size limits;
* this is a practical local single-user guard, **not** a hostile-code sandbox.

Strategy API (daily, long-only, round lots)::

    STRATEGY_PARAMS = {...}          # optional literal parameters

    def on_bar(ctx):
        ctx.date / ctx.bar / ctx.close / ctx.open / ctx.high / ctx.low / ctx.volume
        ctx.bar_index / ctx.position.shares / ctx.position.avg_cost
        ctx.cash / ctx.equity / ctx.params
        ctx.ma(window, offset=0) / ctx.ema(window, offset=0)
        ctx.order_buy(shares=None, reason="")       # None = all-in affordable
        ctx.order_sell(shares=None, reason="")      # None = sell everything
        ctx.order_all(reason="")                    # flat -> buy all, holding -> sell all
        ctx.order_target_percent(percent, reason="")# 0..1 of current equity
        ctx.decision(signal, action, reason, level="info", detail=None)
        ctx.log(message, level="info")

Orders are queued at each close and filled at the next trading day's open.
"""

from __future__ import annotations

import json
import sys
import traceback
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from backend.backtest import ledger as ledger_module  # noqa: E402
from backend.backtest import strategy_store  # noqa: E402
from backend.backtest import engine as backtest_engine  # noqa: E402
from backend.data import benchmarks  # noqa: E402

ENGINE = "workbench_v1"
MAX_BARS = 20000
MAX_PENDING_ORDERS = 100
MAX_LOG_MESSAGES = 20000
SOURCE_FILENAME = "strategy.py"


# ---------------------------------------------------------------------------
# Reduced builtins for user source (defence in depth; validation already ran)
# ---------------------------------------------------------------------------

def _strategy_import(name, globals=None, locals=None, fromlist=(), level=0):
    # datetime's C methods import these helpers via the calling frame's builtins.
    # User-written imports are still checked against ALLOWED_IMPORTS by the AST gate.
    helpers = {"time", "_strptime"}
    if level or (name.split(".")[0] not in strategy_store.ALLOWED_IMPORTS and name not in helpers):
        raise ImportError("策略不允许导入 %s" % name)
    return __import__(name, globals, locals, fromlist, level)


def _safe_builtins():
    builtins = {
        "abs": abs, "all": all, "any": any, "bool": bool, "dict": dict,
        "divmod": divmod, "enumerate": enumerate, "filter": filter, "float": float,
        "format": format, "frozenset": frozenset, "int": int, "isinstance": isinstance,
        "issubclass": issubclass, "len": len, "list": list, "map": map, "max": max,
        "min": min, "object": object, "pow": pow, "print": print, "range": range,
        "reversed": reversed, "round": round, "set": set, "slice": slice,
        "sorted": sorted, "str": str, "sum": sum, "tuple": tuple, "zip": zip,
        "True": True, "False": False, "None": None,
        "Exception": Exception, "ArithmeticError": ArithmeticError,
        "AttributeError": AttributeError, "AssertionError": AssertionError,
        "IndexError": IndexError, "KeyError": KeyError, "LookupError": LookupError,
        "NotImplementedError": NotImplementedError, "RuntimeError": RuntimeError,
        "StopIteration": StopIteration, "TypeError": TypeError, "ValueError": ValueError,
        "ZeroDivisionError": ZeroDivisionError,
        "__build_class__": __build_class__,
        "__import__": _strategy_import,
    }
    return builtins


SAFE_BUILTINS = _safe_builtins()


# ---------------------------------------------------------------------------
# Strategy context (the only API user source may touch)
# ---------------------------------------------------------------------------

class Position:
    """Immutable snapshot of the account position exposed to strategy code."""

    __slots__ = ("_shares", "_avg_cost", "_market_value")

    def __init__(self, shares, avg_cost, market_value):
        self._shares = int(shares)
        self._avg_cost = float(avg_cost)
        self._market_value = float(market_value)

    @property
    def shares(self):
        return self._shares

    @property
    def avg_cost(self):
        return self._avg_cost

    @property
    def avgCost(self):
        return self._avg_cost

    @property
    def market_value(self):
        return self._market_value

    @property
    def marketValue(self):
        return self._market_value


class StrategyContext:
    """Read-only market/account view plus order methods for one close."""

    __slots__ = ("_runner", "_bar", "_index", "_day_index", "_params")

    def __init__(self, runner, bar, index, day_index):
        self._runner = runner
        self._bar = dict(bar)
        self._index = int(index)
        self._day_index = int(day_index)
        self._params = dict(runner.strategy_params)

    # -- market data ------------------------------------------------------------
    @property
    def date(self):
        return str(self._bar["date"])

    @property
    def bar(self):
        return dict(self._bar)

    @property
    def close(self):
        return float(self._bar["close"])

    @property
    def open(self):
        return float(self._bar["open"])

    @property
    def high(self):
        return float(self._bar["high"])

    @property
    def low(self):
        return float(self._bar["low"])

    @property
    def volume(self):
        return float(self._bar["volume"])

    @property
    def bar_index(self):
        """Index of this bar in the frozen snapshot (warm-up bars included)."""
        return self._index

    @property
    def day_index(self):
        """0-based index inside the selected backtest range."""
        return self._day_index

    def ma(self, window, offset=0):
        window = self._int(window, "window", 1, 5000)
        offset = self._int(offset, "offset", 0, 5000)
        end = self._index - offset
        if end + 1 < window:
            return None
        closes = self._runner.closes
        chunk = closes[end - window + 1:end + 1]
        return sum(chunk) / window

    def ema(self, window, offset=0):
        window = self._int(window, "window", 1, 5000)
        offset = self._int(offset, "offset", 0, 5000)
        end = self._index - offset
        if end < 0:
            return None
        return self._runner.ema_value(window, end)

    # -- account -----------------------------------------------------------------
    @property
    def position(self):
        account = self._runner.account
        return Position(account.shares, account.avg_cost, account.position_value)

    @property
    def cash(self):
        return self._runner.account.cash

    @property
    def equity(self):
        return self._runner.account.equity_value

    @property
    def params(self):
        return dict(self._params)

    # -- orders / decisions ------------------------------------------------------
    def order_buy(self, shares=None, reason=""):
        return self._runner.account.order_buy(shares=shares, reason=reason)

    def order_sell(self, shares=None, reason=""):
        return self._runner.account.order_sell(shares=shares, reason=reason)

    def order_all(self, reason=""):
        return self._runner.account.order_all(reason=reason)

    def order_target_percent(self, percent, reason=""):
        return self._runner.account.order_target_percent(percent, reason=reason)

    def decision(self, signal, action, reason="", level="info", detail=None):
        return self._runner.account.add_decision(signal, action, reason, level, detail)

    def log(self, message, level="info"):
        return self._runner.account.log(message, level)

    # -- helpers -----------------------------------------------------------------
    @staticmethod
    def _int(value, label, minimum, maximum):
        if isinstance(value, bool) or not isinstance(value, int):
            raise ledger_module.LedgerError("INVALID_ORDER", "%s 必须是整数" % label)
        if value < minimum or value > maximum:
            raise ledger_module.LedgerError(
                "INVALID_ORDER", "%s 需在 %d～%d 之间" % (label, minimum, maximum))
        return value


# ---------------------------------------------------------------------------
# Runner
# ---------------------------------------------------------------------------

class RunnerError(Exception):
    def __init__(self, code, message, line=None, column=None, errors=None):
        super().__init__(message)
        self.code, self.message = code, message
        self.line, self.column = line, column
        self.errors = list(errors or [])


class StrategyRunner:
    def __init__(self, spec):
        self.spec = spec
        self.strategy = spec.get("strategy") or {}
        self.params = spec.get("params") or {}
        self.closes = []
        self.strategy_params = {}
        self.account = None
        self._ema_cache = {}

    # -- data --------------------------------------------------------------------
    def _load_json(self, raw_path, label):
        if not isinstance(raw_path, str) or not raw_path:
            raise RunnerError("INVALID_INPUT", "缺少%s路径" % label)
        path = Path(raw_path)
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except OSError as exc:
            raise RunnerError("DATA_UNAVAILABLE", "%s文件不可用（%s）" % (label, type(exc).__name__)) from exc
        except ValueError as exc:
            raise RunnerError("DATA_INVALID", "%s文件不是有效 JSON" % label) from exc

    def _load_bars(self):
        payload = self._load_json(self.spec.get("dataPath"), "日线快照")
        bars = payload.get("bars") if isinstance(payload, dict) else None
        if not isinstance(bars, list) or not bars:
            raise RunnerError("DATA_INSUFFICIENT", "数据快照为空")
        if len(bars) > MAX_BARS:
            raise RunnerError("DATA_INVALID", "日线数量超过上限 %d" % MAX_BARS)
        # Same content contract as jobs.snapshot_document; hash the raw frozen rows
        # before coercing fields, including prices/volume unused by this strategy.
        actual = backtest_engine.digest({"code": payload.get("code"),
                                         "adjustment": payload.get("adjustment"), "bars": bars})
        expected = (self.spec.get("input") or {}).get("dataHash")
        if (payload.get("hash") != actual or (expected and expected != actual)
                or payload.get("code") != self.params.get("code")
                or payload.get("adjustment") != "qfq"):
            raise RunnerError("DATA_HASH_MISMATCH", "日线快照内容与冻结数据摘要不一致，拒绝执行")
        cleaned, previous = [], ""
        for bar in bars:
            if not isinstance(bar, dict):
                raise RunnerError("DATA_INVALID", "日线快照格式不正确")
            try:
                date = str(bar["date"])
                item = {"date": date, "open": float(bar["open"]), "close": float(bar["close"]),
                        "high": float(bar["high"]), "low": float(bar["low"]),
                        "volume": float(bar["volume"])}
            except (KeyError, TypeError, ValueError) as exc:
                raise RunnerError("DATA_INVALID", "日线快照字段不正确") from exc
            if not all(value > 0 for value in (item["open"], item["close"])):
                raise RunnerError("DATA_INVALID", "日线价格必须大于 0")
            if date <= previous:
                raise RunnerError("DATA_INVALID", "日线日期必须严格递增")
            previous = date
            cleaned.append(item)
        return payload, cleaned

    def _load_benchmark(self):
        path = self.spec.get("benchmarkPath")
        if not path:
            return None
        payload = self._load_json(path, "指数基准快照")
        if not isinstance(payload, dict) or not isinstance(payload.get("bars"), list) or not payload["bars"]:
            raise RunnerError("DATA_INSUFFICIENT", "指数基准快照为空")
        try:
            actual = benchmarks.snapshot_document(
                payload, payload["bars"], payload.get("retrievedAt"),
                self.params.get("start"), self.params.get("end"))["hash"]
        except (KeyError, TypeError, ValueError) as exc:
            raise RunnerError("DATA_INVALID", "指数基准快照格式不正确") from exc
        expected = (self.spec.get("input") or {}).get("benchmarkHash")
        if payload.get("hash") != actual or (expected and expected != actual):
            raise RunnerError("BENCHMARK_HASH_MISMATCH", "指数快照内容与冻结数据摘要不一致，拒绝执行")
        return payload

    def _load_source(self):
        path = self.spec.get("sourcePath")
        if not isinstance(path, str) or not path:
            raise RunnerError("INVALID_INPUT", "缺少冻结源代码路径")
        try:
            source = Path(path).read_text(encoding="utf-8")
        except OSError as exc:
            raise RunnerError("SOURCE_MISSING", "冻结源代码缺失") from exc
        expected = (self.strategy or {}).get("codeSha256")
        actual = strategy_store.code_sha256(source)
        if expected and expected != actual:
            raise RunnerError("SOURCE_HASH_MISMATCH",
                              "冻结源代码与保存版本的 codeSha256 不一致，拒绝执行")
        return source

    def _prepare(self):
        payload, bars = self._load_bars()
        data_hash = payload.get("hash") if isinstance(payload, dict) else None
        benchmark = self._load_benchmark()
        source = self._load_source()
        validation = strategy_store.validate_source(source)
        if not validation["ok"]:
            raise RunnerError("INVALID_STRATEGY",
                              "策略源代码未通过校验：%s" % validation["errors"][0]["message"],
                              validation["errors"][0].get("line"),
                              validation["errors"][0].get("column"),
                              errors=validation["errors"])
        try:
            code = compile(source, SOURCE_FILENAME, "exec")
        except SyntaxError as exc:  # validation already compiled; defensive
            raise RunnerError("STRATEGY_ERROR", "策略语法错误：%s" % (exc.msg or ""),
                              exc.lineno, exc.offset) from exc
        namespace = {"__builtins__": dict(SAFE_BUILTINS), "__name__": "user_strategy"}
        try:
            exec(code, namespace)  # the frozen, validated strategy module
        except BaseException as exc:  # noqa: BLE001 - user module level must fail the run
            raise self._user_error(exc) from None
        on_bar = namespace.get("on_bar")
        if not callable(on_bar):
            raise RunnerError("INVALID_STRATEGY", "必须定义 on_bar(ctx) 函数")
        self.closes = [bar["close"] for bar in bars]
        self.strategy_params = dict(validation.get("paramsDefaults") or {})
        identity = dict(self.spec.get("input") or {})
        identity.setdefault("engine", ENGINE)
        identity["dataHash"] = data_hash or identity.get("dataHash") or ""
        if benchmark is not None:
            identity["benchmarkHash"] = benchmark.get("hash") or identity.get("benchmarkHash") or ""
        self.account = ledger_module.DailyLedger(
            self.params.get("code") or "", self.params, input_info=identity, benchmark=benchmark)
        return on_bar, bars

    def _user_error(self, exc):
        line = column = None
        for frame in traceback.extract_tb(exc.__traceback__):
            if frame.filename == SOURCE_FILENAME:
                line = frame.lineno
        if isinstance(exc, ledger_module.LedgerError):
            code = exc.code
        elif isinstance(exc, (SyntaxError, IndentationError)):
            code, line = "STRATEGY_ERROR", getattr(exc, "lineno", None)
            column = getattr(exc, "offset", None)
        else:
            code = "STRATEGY_ERROR"
        message = "%s: %s" % (type(exc).__name__, str(exc))
        if len(message) > 500:
            message = message[:497] + "..."
        return RunnerError(code, message, line, column)

    def ema_value(self, window, upto):
        entry = self._ema_cache.get(window)
        if entry is None:
            entry = {"values": [], "k": 2.0 / (window + 1)}
            self._ema_cache[window] = entry
        values = entry["values"]
        k = entry["k"]
        while len(values) <= upto:
            index = len(values)
            previous = values[-1] if values else None
            close = self.closes[index]
            values.append(close if previous is None else close * k + previous * (1 - k))
        return values[upto]

    # -- main loop ---------------------------------------------------------------
    def run(self):
        on_bar, bars = self._prepare()
        start = self.params.get("start")
        end = self.params.get("end")
        if not isinstance(start, str) or not isinstance(end, str):
            raise RunnerError("INVALID_INPUT", "缺少回测区间")
        in_range = [index for index, bar in enumerate(bars) if start <= bar["date"] <= end]
        if len(in_range) < 2:
            raise RunnerError("DATA_INSUFFICIENT",
                              "所选区间内交易日不足（需要至少 2 个交易日），无法形成下一交易日开盘成交")
        account = self.account
        for day_index, index in enumerate(in_range):
            bar = bars[index]
            account.begin_bar(bar, index)
            if account.pending:
                account.execute_pending(bar)
            if len(account.decisions) > MAX_LOG_MESSAGES:
                raise RunnerError("TOO_MANY_EVENTS", "策略决策/日志事件过多，已终止")
            context = StrategyContext(self, bar, index, day_index)
            try:
                on_bar(context)
            except BaseException as exc:  # noqa: BLE001 - user code errors fail the run
                raise self._user_error(exc) from None
            if len(account.pending) > MAX_PENDING_ORDERS:
                raise RunnerError("TOO_MANY_ORDERS",
                                  "单个交易日挂起委托超过 %d 笔，已终止" % MAX_PENDING_ORDERS)
            account.mark_close(bar)
        return account.finish(bars[in_range[-1]])


# ---------------------------------------------------------------------------
# Public entry points
# ---------------------------------------------------------------------------

def build_error_payload(error):
    payload = {"ok": False, "code": error.code, "message": error.message}
    if error.line is not None:
        payload["line"] = error.line
    if error.column is not None:
        payload["column"] = error.column
    if error.errors:
        payload["errors"] = error.errors
    return payload


def execute_spec(spec):
    """Run one frozen strategy version and return ``{ok, ledger|error}``.

    Controlled failures are returned, never raised: the job store reads the result,
    writes ``ledger.json``/``error.json`` and decides whether the run may be published.
    """
    if not isinstance(spec, dict):
        return {"ok": False, "error": {"code": "RUNNER_INPUT", "message": "运行参数需为对象"}}
    try:
        ledger = StrategyRunner(spec).run()
    except RunnerError as error:
        return {"ok": False, "error": build_error_payload(error)}
    except ledger_module.LedgerError as error:
        return {"ok": False, "error": {"code": error.code, "message": error.message}}
    except BaseException as exc:  # noqa: BLE001 - never publish an unhandled crash as a result
        detail = traceback.format_exc(limit=4)
        return {"ok": False, "error": {"code": "RUNNER_ERROR",
                                       "message": "账本运行器内部错误（%s）" % type(exc).__name__,
                                       "detail": detail[-1500:]}}
    validation = ledger_module.validate(ledger)
    if not validation["ok"]:
        return {"ok": False, "error": {
            "code": "LEDGER_RECONCILIATION_FAILED",
            "message": "账本发布前校验未通过：%s"
                       % "；".join(item["message"] for item in validation["errors"][:4]),
            "errors": validation["errors"],
        }}
    return {"ok": True, "ledger": ledger}


def _write_json(path, payload):
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_name(target.name + ".tmp")
    temp.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    temp.replace(target)


def main(argv=None):
    argv = list(sys.argv if argv is None else argv)
    if len(argv) != 2:
        sys.stderr.write("usage: program_runner.py <run.json>\n")
        return 2
    spec_path = Path(argv[1])
    try:
        spec = json.loads(spec_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        sys.stderr.write("无法读取运行参数：%s\n" % exc)
        return 2
    result = execute_spec(spec)
    output_path = spec.get("outputPath")
    error_path = spec.get("errorPath")
    if result["ok"]:
        try:
            _write_json(output_path, result["ledger"])
        except OSError as exc:
            sys.stderr.write("无法写入账本：%s\n" % exc)
            return 3
        return 0
    error = result["error"]
    try:
        _write_json(error_path, dict(error, ok=False))
    except OSError:
        pass
    if error.get("code") in ("RUNNER_ERROR", "RUNNER_INPUT"):
        sys.stderr.write("%s: %s\n" % (error.get("code"), error.get("message")))
        detail = error.get("detail")
        if detail:
            sys.stderr.write(detail + "\n")
        return 3
    return 0


if __name__ == "__main__":
    sys.exit(main())
