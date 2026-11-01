"""Deterministic A-share daily moving-average backtest (first vertical slice).

This module is shared by the Python service and the generated Notebook: both call
``run()`` with the same bars/params and must get the same ``resultHash``. It is pure
stdlib and has no I/O, so the calculation can be re-run and hand-checked.

Rule ``ma_cross_v1`` (fixed, not user code):
  signal on close of day t (fast MA crosses slow MA) -> trade at open of day t+1;
  one symbol, all-in in round lots of 100 shares, no leverage, no short selling.

Costs: commission (bps, per side, minimum 5 CNY), stamp duty on sell only,
slippage on both sides. Limit-up/down, suspension and dividends are NOT modelled
and are reported in ``limits``.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import math

from backend.data import benchmarks

SCHEMA_VERSION = 1
ENGINE = "ma_cross_v1"
ENGINE_SHA256_PLACEHOLDER = "engine-sha256-is-recorded-by-the-job-store"
LOT = 100
MIN_COMMISSION = 5.0
TRADING_DAYS = 252

# ---------------------------------------------------------------------------
# Data contract: the only fields a backtest may use in this version.
# Anything not listed here does not exist in the daily snapshot, so a request that
# asks for it must fail instead of silently computing on missing data.
# ---------------------------------------------------------------------------
CONTRACT_VERSION = 1
DATA_FIELDS = [
    {"name": "date", "label": "交易日", "unit": "YYYY-MM-DD", "adjustment": "—", "used": True},
    {"name": "open", "label": "开盘价", "unit": "元", "adjustment": "前复权", "used": True},
    {"name": "high", "label": "最高价", "unit": "元", "adjustment": "前复权", "used": False},
    {"name": "low", "label": "最低价", "unit": "元", "adjustment": "前复权", "used": False},
    {"name": "close", "label": "收盘价", "unit": "元", "adjustment": "前复权", "used": True},
    {"name": "volume", "label": "成交量", "unit": "手（1 手 = 100 股）", "adjustment": "未复权", "used": False},
]
DERIVED_FIELDS = [
    {"name": "涨跌幅 / 区间收益 / 净值", "basis": "close 序列"},
    {"name": "MA、EMA、MACD、RSI、BOLL、ATR、KDJ 等价格指标", "basis": "close / high / low"},
    {"name": "成交量均线、量比（需明确单位与窗口）", "basis": "volume（手）"},
    {"name": "最大回撤、波动率、夏普", "basis": "净值序列"},
    {"name": "佣金、印花税、滑点与成交价", "basis": "成交价 + 请求参数"},
]
EXCLUDED_FIELDS = [
    {"category": "估值与财务", "examples": "PE、PB、ROE、EPS、营收、净利润、现金流"},
    {"category": "股本与市值", "examples": "总市值、流通市值、流通股本（行情页有实时值，但没有历史序列）"},
    {"category": "换手率 / 成交额", "examples": "日线 bar 不提供；换手率还需要流通股本"},
    {"category": "行业与板块", "examples": "行业分类、板块归属、指数成分与权重"},
    {"category": "分红送转明细", "examples": "源在除权日附带事件，但 v1 合同不使用、不承诺"},
    {"category": "停牌与涨跌停", "examples": "缺 bar 不等于停牌；涨跌停价需精确规则与昨收"},
    {"category": "资金与情绪", "examples": "北向资金、融资融券、龙虎榜、股东户数"},
    {"category": "更高频数据", "examples": "分钟线、逐笔成交、盘口"},
    {"category": "其他市场", "examples": "港股、美股、期货、可转债、加密货币"},
]
STRATEGY_CONTRACT = {"id": ENGINE, "name": "均线交叉（MA 快/慢）",
                     "fields": ["date", "open", "close"], "indicators": ["MA"]}
ALLOWED_PARAMS = {"clientRequestId", "strategy", "code", "start", "end", "fast", "slow", "capital",
                  "commissionBps", "stampDutyBps", "slippageBps", "benchmark"}


def data_contract():
    """Machine-readable scope shown by the API/UI and stored with every job."""
    return {"version": CONTRACT_VERSION, "strategy": STRATEGY_CONTRACT,
            "fields": DATA_FIELDS, "derived": DERIVED_FIELDS, "excluded": EXCLUDED_FIELDS}


LIMITS = [
    "单标的、日线、全仓，不支持多标的轮动或做空。",
    "未建模涨跌停、停牌与除权除息；开盘价假设可成交。",
    "信号在收盘确认，成交按下一交易日开盘价，含滑点。",
    "佣金每边最低 5 元；印花税仅卖出收取。",
    "历史区间内没有样本外检验，收益不代表未来表现。",
]


class BacktestInputError(ValueError):
    """Invalid structured request (not a data problem)."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def canonical_json(payload):
    return json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def digest(payload):
    return hashlib.sha256(canonical_json(payload).encode("utf-8")).hexdigest()


def _number(raw, name, low, high, integer=False):
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise BacktestInputError("INVALID_INPUT", "%s 必须是数字" % name)
    value = float(raw)
    if not math.isfinite(value) or value < low or value > high:
        raise BacktestInputError("INVALID_INPUT", "%s 超出允许范围" % name)
    if integer and value != int(value):
        raise BacktestInputError("INVALID_INPUT", "%s 必须是整数" % name)
    return int(value) if integer else value


def _date(raw, name):
    if not isinstance(raw, str) or len(raw) != 10:
        raise BacktestInputError("INVALID_INPUT", "%s 需要 YYYY-MM-DD" % name)
    try:
        value = dt.date.fromisoformat(raw)
    except ValueError as exc:
        raise BacktestInputError("INVALID_INPUT", "%s 不是有效日期" % name) from exc
    return value.isoformat()


def normalize_params(raw):
    """Validate the closed schema; unknown fields fail instead of being ignored."""
    if not isinstance(raw, dict):
        raise BacktestInputError("INVALID_INPUT", "缺少回测参数")
    unknown = sorted(set(raw) - ALLOWED_PARAMS)
    if unknown:
        raise BacktestInputError(
            "UNSUPPORTED_FIELD",
            "不支持的字段：%s。本回测只使用交易日、开高低收（前复权）与成交量（手），"
            "指标限于 %s；估值、换手率、行业等字段不在数据源范围内。" % (
                "、".join(unknown), "、".join(STRATEGY_CONTRACT["indicators"])))
    strategy = raw.get("strategy")
    if strategy not in (None, "", ENGINE):
        raise BacktestInputError("UNSUPPORTED_STRATEGY",
                                 "首版只支持 %s；请勿引用未接入的指标或字段" % ENGINE)
    code = str(raw.get("code") or "").strip()
    if len(code) != 6 or not code.isdigit():
        raise BacktestInputError("INVALID_INPUT", "请输入六位 A 股代码")
    start, end = _date(raw.get("start"), "开始日期"), _date(raw.get("end"), "结束日期")
    if start >= end:
        raise BacktestInputError("INVALID_INPUT", "结束日期必须晚于开始日期")
    fast = _number(raw.get("fast"), "快线周期", 2, 120, integer=True)
    slow = _number(raw.get("slow"), "慢线周期", 3, 250, integer=True)
    if fast >= slow:
        raise BacktestInputError("INVALID_INPUT", "快线周期必须小于慢线周期")
    normalized = {
        "strategy": ENGINE,
        "code": code,
        "start": start,
        "end": end,
        "fast": fast,
        "slow": slow,
        "capital": _number(raw.get("capital"), "初始资金", 1000, 100000000),
        "commissionBps": _number(raw.get("commissionBps"), "佣金", 0, 100),
        "stampDutyBps": _number(raw.get("stampDutyBps"), "印花税", 0, 100),
        "slippageBps": _number(raw.get("slippageBps"), "滑点", 0, 100),
    }
    benchmark_id = raw.get("benchmark")
    if benchmark_id not in (None, ""):
        try:
            normalized["benchmark"] = benchmarks.get(benchmark_id)["id"]
        except benchmarks.BenchmarkError as exc:
            raise BacktestInputError(exc.code, exc.message) from exc
    return normalized


def _closes(bars, index, window):
    return [bar["close"] for bar in bars[index - window + 1:index + 1]]


def _round(value):
    return round(value + 1e-9, 6)


def run(bars, params, data_hash="", request_digest="", benchmark=None):
    """Run the fixed rule. ``bars`` must be date-sorted daily dicts from the snapshot.

    ``benchmark`` is an optional frozen price-index snapshot (``date``/``close`` bars plus
    source metadata). Without it the result keeps the original schema and hash exactly;
    with it, ``equity[].index`` and the comparison metrics are added.
    """
    if not isinstance(bars, list) or not bars:
        raise BacktestInputError("DATA_INSUFFICIENT", "数据快照为空")
    fast, slow = int(params["fast"]), int(params["slow"])
    if len(bars) < slow + 1:
        raise BacktestInputError("DATA_INSUFFICIENT", "日线数量不足以计算慢线（需要至少 %d 条）" % (slow + 1))
    start, end = params["start"], params["end"]
    in_range = [index for index, bar in enumerate(bars) if start <= bar["date"] <= end]
    if len(in_range) < 2:
        raise BacktestInputError("DATA_INSUFFICIENT", "所选区间内交易日不足")

    capital = float(params["capital"])
    commission_rate = float(params["commissionBps"]) / 10000.0
    stamp_rate = float(params["stampDutyBps"]) / 10000.0
    slippage = float(params["slippageBps"]) / 10000.0

    cash, shares, entry, entry_position = capital, 0, None, 0
    equity, trades, notes = [], [], []
    lot_noted = False
    peak, max_drawdown = capital, 0.0
    first_close = bars[in_range[0]]["close"]
    exposure_days = 0

    def commission(gross):
        return max(MIN_COMMISSION, gross * commission_rate) if gross > 0 else 0.0

    for position, index in enumerate(in_range):
        bar = bars[index]
        previous = bars[index - 1] if index > 0 else None
        before = bars[index - 2] if index > 1 else None
        # Trade at today's open using yesterday's confirmed close signal.
        if previous is not None and before is not None and index - 1 >= slow:
            prev_fast = sum(_closes(bars, index - 1, fast)) / fast
            prev_slow = sum(_closes(bars, index - 1, slow)) / slow
            prior_fast = sum(_closes(bars, index - 2, fast)) / fast
            prior_slow = sum(_closes(bars, index - 2, slow)) / slow
            golden = prior_fast <= prior_slow and prev_fast > prev_slow
            death = prior_fast >= prior_slow and prev_fast < prev_slow
            if golden and shares == 0:
                fill = bar["open"] * (1 + slippage)
                quantity = int(cash / (fill * (1 + commission_rate)) // LOT * LOT)
                while quantity >= LOT and quantity * fill + commission(quantity * fill) > cash:
                    quantity -= LOT
                if quantity < LOT and not lot_noted:
                    notes.append("初始资金不足一手：当时价格约 %.2f 元，买 100 股约需 %.0f 元" % (fill, fill * LOT))
                    lot_noted = True
                if quantity >= LOT:
                    gross = quantity * fill
                    fee = commission(gross)
                    cash -= gross + fee
                    shares, entry = quantity, {"date": bar["date"], "price": fill, "fee": fee}
                    entry_position = position
            elif death and shares > 0:
                fill = bar["open"] * (1 - slippage)
                gross = shares * fill
                fee = commission(gross) + gross * stamp_rate
                cash += gross - fee
                trades.append({
                    "entryDate": entry["date"], "entryPrice": _round(entry["price"]), "exitDate": bar["date"],
                    "exitPrice": _round(fill), "shares": shares, "holdDays": position - entry_position,
                    "pnl": _round(gross - fee - (entry["price"] * shares + entry["fee"])),
                    "returnPct": _round((gross - fee) / (entry["price"] * shares + entry["fee"]) - 1),
                })
                shares, entry = 0, None
        if shares:
            exposure_days += 1
        value = cash + shares * bar["close"]
        peak = max(peak, value)
        max_drawdown = max(max_drawdown, (peak - value) / peak if peak else 0.0)
        equity.append({"date": bar["date"], "equity": _round(value),
                       "benchmark": _round(capital * bar["close"] / first_close)})

    final = equity[-1]["equity"]
    returns = []
    for previous, current in zip(equity, equity[1:]):
        if previous["equity"]:
            returns.append(current["equity"] / previous["equity"] - 1)
    mean = sum(returns) / len(returns) if returns else 0.0
    variance = sum((value - mean) ** 2 for value in returns) / len(returns) if returns else 0.0
    std = math.sqrt(variance)
    wins = [trade for trade in trades if trade["pnl"] > 0]
    result = {
        "schemaVersion": SCHEMA_VERSION,
        "engine": ENGINE,
        "input": {"dataHash": data_hash, "requestDigest": request_digest, "engine": ENGINE},
        "metrics": {
            "startEquity": _round(capital),
            "finalEquity": _round(final),
            "totalReturn": _round(final / capital - 1),
            "annualizedReturn": _round((final / capital) ** (TRADING_DAYS / max(1, len(equity) - 1)) - 1),
            "maxDrawdown": _round(max_drawdown),
            "sharpe": _round(mean / std * math.sqrt(TRADING_DAYS)) if std > 0 else 0.0,
            "tradeCount": len(trades),
            "winRate": _round(len(wins) / len(trades)) if trades else 0.0,
            "benchmarkReturn": _round(equity[-1]["benchmark"] / capital - 1),
            "exposureDays": exposure_days,
            "tradingDays": len(equity),
        },
        "equity": equity,
        "trades": trades,
        "openPosition": ({"entryDate": entry["date"], "entryPrice": _round(entry["price"]),
                          "shares": shares, "marketValue": _round(shares * bars[in_range[-1]]["close"])}
                         if entry and shares else None),
        "limits": list(LIMITS),
        "notes": notes,
    }
    if params.get("benchmark") and not benchmark:
        raise BacktestInputError("DATA_INSUFFICIENT", "缺少所选指数基准的冻结快照，无法进行同区间比较")
    if benchmark:
        if params.get("benchmark") != benchmark.get("id"):
            raise BacktestInputError("INVALID_INPUT", "指数基准参数与冻结快照不一致")
        index_bars = benchmark.get("bars") or []
        if not index_bars:
            raise BacktestInputError("DATA_INSUFFICIENT", "指数快照为空，无法进行同区间比较")
        index_close = {bar["date"]: bar["close"] for bar in index_bars}
        missing = [point["date"] for point in equity if point["date"] not in index_close]
        if missing:
            raise BacktestInputError(
                "DATA_INSUFFICIENT",
                "指数日线与个股交易日不一致：缺少 %d 个共同交易日（例如 %s），不能静默缩短比较区间"
                % (len(missing), "、".join(missing[:3])))
        first_date, last_date = equity[0]["date"], equity[-1]["date"]
        first_index, last_index = index_close[first_date], index_close[last_date]
        if not first_index:
            raise BacktestInputError("DATA_INSUFFICIENT", "指数基准首日收盘价无效")
        for point in equity:
            point["index"] = _round(capital * index_close[point["date"]] / first_index)
        index_return = last_index / first_index - 1
        result["input"]["benchmarkHash"] = benchmark.get("hash") or ""
        result["index"] = {
            "id": benchmark.get("id"), "name": benchmark.get("name"),
            "symbol": benchmark.get("symbol"), "type": "price_index",
            "adjustment": benchmark.get("adjustment"), "source": benchmark.get("source"),
            "sourceUrl": benchmark.get("sourceUrl"), "note": benchmark.get("note"),
            "asOf": benchmark.get("asOf"), "retrievedAt": benchmark.get("retrievedAt"),
            "hash": benchmark.get("hash"), "firstDate": first_date, "lastDate": last_date,
            "firstClose": _round(first_index), "lastClose": _round(last_index),
        }
        result["comparison"] = {"start": first_date, "end": last_date,
                                "tradingDays": len(equity)}
        result["metrics"]["indexReturn"] = _round(index_return)
        result["metrics"]["returnDifferencePct"] = _round(
            ((final / capital - 1) - index_return) * 100)
        result["limits"] = list(LIMITS) + [
            "指数基准为价格指数，不含成分股分红、指数基金费用与可交易性；"
            "指数曲线按同区间首个共同交易日收盘归一化。收益差为累计收益之差（百分点），不是风险调整后的 alpha。",
        ]
    result["resultHash"] = digest(result)
    return result
