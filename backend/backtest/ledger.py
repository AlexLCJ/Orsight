"""Daily single-symbol result ledger: fills, positions, equity and reconciliation.

This module is pure stdlib and has no I/O. It is used by
``backend/backtest/program_runner.py`` inside the execution child and by
``backend/backtest/jobs.py`` as an independent publish gate: a ledger is only
published when structural validation *and* recomputed arithmetic reconciliation pass.

Accounting conventions (published in ``limits`` as well):

* cash/amounts are CNY; prices are forward-adjusted; shares are integer shares;
* commission is per-side bps with a 5 CNY minimum; stamp duty is charged on sells only;
* slippage is applied to the fill price and recorded as ``slippageAmount`` so it is
  never deducted from cash twice;
* ``fills`` are individual fills including a still-open entry; ``completedTrades`` are
  flat-to-flat round trips and are counted separately;
* ``equity = cash + positionValue`` every day, and
  ``finalEquity == initialCash + realizedPnl + unrealizedPnl`` (cost basis includes
  buy-side fees).
"""

from __future__ import annotations

import hashlib
import json
import math
import re

SCHEMA_VERSION = 1
LEDGER_KIND = "daily_single_symbol"
LOT = 100
MIN_COMMISSION = 5.0
TRADING_DAYS = 252
MAX_LEDGER_FILLS = 100000
MAX_LEDGER_DAYS = 20000
MAX_LEDGER_DECISIONS = 200000
LEVELS = ("debug", "info", "warning", "error")
SIDES = ("buy", "sell")
FILL_KEYS = ("fillId", "decisionDate", "date", "code", "side", "shares", "price",
             "grossAmount", "commission", "stampDuty", "slippageAmount", "feeTotal",
             "netCashFlow", "cashAfter", "sharesAfter", "reason", "decisionId",
             "timePrecision")
POSITION_KEYS = ("date", "code", "shares", "avgCost", "close", "marketValue", "weight",
                 "unrealizedPnl", "realizedPnl", "cash", "equity")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

LIMITS = [
    "单标的、日线、整手（100 股）交易，全仓/部分仓位；不做空、不加杠杆、不做 T+0。",
    "策略在当日收盘后决策，委托统一在下一交易日开盘成交；未建模涨跌停、停牌、"
    "除权除息、真实盘口与流动性冲击。",
    "佣金每边按 bps 收取且最低 5 元；印花税仅卖出收取；滑点计入成交价并单独记录金额，"
    "不重复从现金扣除。",
    "策略源代码在本地受控子进程中执行：独立进程组、环境变量白名单、超时/取消、"
    "CPU/内存/文件大小限制；这是本地单用户实用约束，不是敌对代码安全沙箱。",
    "历史区间内没有样本外检验，回测收益不代表未来表现，也不构成投资建议。",
]

BENCHMARK_LIMIT = (
    "同标的买入持有按相同时段首个交易日收盘价归一化；指数基准为价格指数，不含成分股分红、"
    "指数基金费用与可交易性，收益差为累计收益之差（百分点），不是风险调整后的 alpha。"
)


class LedgerError(ValueError):
    """User-facing strategy/accounting error; the runner maps it to a run error."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def digest(payload):
    canonical = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def ledger_hash(ledger):
    """Deterministic hash over a ledger without its own hash field."""
    return digest({key: value for key, value in ledger.items() if key != "ledgerHash"})


def _round(value):
    return round(float(value), 6)


def _number(value, label):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise LedgerError("INVALID_ORDER", "%s 必须是数字" % label)
    result = float(value)
    if not math.isfinite(result):
        raise LedgerError("INVALID_ORDER", "%s 必须是有限数字" % label)
    return result


def _price(value, label):
    result = _number(value, label)
    if result <= 0:
        raise LedgerError("INVALID_ORDER", "%s 必须大于 0" % label)
    return result


def _shares(value, label, allow_none=True):
    if value is None and allow_none:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise LedgerError("INVALID_ORDER", "%s 必须是整数股数" % label)
    if isinstance(value, float):
        if not value.is_integer():
            raise LedgerError("INVALID_ORDER", "%s 必须是整数股数" % label)
        value = int(value)
    if value <= 0:
        raise LedgerError("INVALID_ORDER", "%s 必须大于 0" % label)
    if value > 100000000:
        raise LedgerError("INVALID_ORDER", "%s 过大" % label)
    return int(value)


def _text(value, label, limit=200):
    if value is None:
        return ""
    if not isinstance(value, str):
        raise LedgerError("INVALID_ORDER", "%s 需为文本" % label)
    return value.strip()[:limit]


def _jsonable_detail(value):
    if value is None:
        return None
    try:
        text = json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)
    except (TypeError, ValueError):
        raise LedgerError("INVALID_DECISION", "decision detail 需为可序列化 JSON") from None
    if len(text) > 2000:
        raise LedgerError("INVALID_DECISION", "decision detail 过大")
    return json.loads(text)


def _close(left, right):
    """Arithmetic comparison with the tolerance used by reconciliation checks.

    Monetary fields are rounded to 6 decimals per fill/day; a long chain of such
    roundings can legitimately drift by a few 1e-6 yuan without any accounting
    error. A 1e-4 yuan floor (and a small relative term for large balances) keeps
    the reconciliation honest while avoiding false LEDGER_RECONCILIATION_FAILED
    for valid strategies. Structural errors (missing/wrong amounts, share deltas,
    date/series mismatches) are far larger than this tolerance.
    """
    if isinstance(left, bool) or isinstance(right, bool):
        return left == right
    if isinstance(left, (int, float)) and isinstance(right, (int, float)):
        if not (math.isfinite(float(left)) and math.isfinite(float(right))):
            return False
        return abs(float(left) - float(right)) <= max(1e-4, 1e-9 * max(abs(float(left)), abs(float(right))))
    return left == right


class DailyLedger:
    """Sequential daily accounting for one symbol.

    Usage per trading day in the selected range::

        ledger.begin_bar(bar, bar_index)
        ledger.execute_pending(bar)      # fills queued on the previous close at today's open
        ... strategy on_bar runs and queues new orders ...
        ledger.mark_close(bar)

    ``finish()`` dismisses orders that never got a next trading day and returns the
    complete ledger (including reconciliation). The object is intentionally not
    thread-safe: one child process owns exactly one ledger.
    """

    def __init__(self, code, params, input_info=None, benchmark=None):
        self.code = str(code)
        self.params = dict(params or {})
        self.capital = _price(self.params.get("capital"), "初始资金")
        self.commission_rate = float(self.params.get("commissionBps") or 0) / 10000.0
        self.stamp_rate = float(self.params.get("stampDutyBps") or 0) / 10000.0
        self.slippage_rate = float(self.params.get("slippageBps") or 0) / 10000.0
        self.input_info = dict(input_info or {})
        self.benchmark = benchmark
        self.index_close = {}
        if benchmark:
            for bar in benchmark.get("bars") or []:
                try:
                    self.index_close[str(bar["date"])] = float(bar["close"])
                except (KeyError, TypeError, ValueError):
                    continue
        self.cash = self.capital
        self.shares = 0
        self.sellable_shares = 0
        self.cost_basis = 0.0
        self.realized = 0.0
        self.open_cycle_realized = 0.0
        self.fills = []
        self.decisions = []
        self.equity = []
        self.positions = []
        self.completed = []
        self.pending = []
        self.peak = self.capital
        self.exposure_days = 0
        self.cycle = None
        self.current_bar = None
        self.current_date = ""
        self.current_index = -1
        self.first_close = None
        self.first_index_close = None
        self._decision_seq = 0
        self._fill_seq = 0

    # -- state exposed to the strategy context ------------------------------------
    @property
    def position_value(self):
        if not self.shares or self.current_bar is None:
            return 0.0
        return self.shares * float(self.current_bar["close"])

    @property
    def equity_value(self):
        return self.cash + self.position_value

    @property
    def avg_cost(self):
        if not self.shares:
            return 0.0
        return self.cost_basis / self.shares

    def _commission(self, gross):
        if gross <= 0:
            return 0.0
        return max(MIN_COMMISSION, gross * self.commission_rate)

    # -- day lifecycle ------------------------------------------------------------
    def begin_bar(self, bar, bar_index):
        # Only shares carried from the previous trading day are available to sell.
        self.sellable_shares = self.shares
        self.current_bar = bar
        self.current_date = str(bar["date"])
        self.current_index = int(bar_index)

    def mark_close(self, bar):
        """Snapshot the daily positions/equity rows and the benchmark series."""
        close = _price(bar["close"], "收盘价")
        position_value = self.shares * close
        equity_value = self.cash + position_value
        self.peak = max(self.peak, equity_value)
        drawdown = equity_value / self.peak - 1 if self.peak else 0.0
        if self.first_close is None:
            self.first_close = close
        self.equity.append({
            "date": self.current_date,
            "cash": _round(self.cash),
            "positionValue": _round(position_value),
            "equity": _round(equity_value),
            "drawdown": _round(drawdown),
            "benchmarkEquity": _round(self.capital * close / self.first_close) if self.first_close else _round(self.capital),
            "benchmarkClose": _round(close),
        })
        point = self.equity[-1]
        if self.benchmark:
            if self.current_date not in self.index_close:
                raise LedgerError(
                    "DATA_INSUFFICIENT",
                    "指数基准与个股交易日不一致：缺少 %s 的指数收盘价，不能静默缩短比较区间"
                    % self.current_date)
            index_close = self.index_close[self.current_date]
            if self.first_index_close is None:
                self.first_index_close = index_close
            if not self.first_index_close:
                raise LedgerError("DATA_INSUFFICIENT", "指数基准首日收盘价无效")
            point["indexClose"] = _round(index_close)
            point["indexEquity"] = _round(self.capital * index_close / self.first_index_close)
        self.positions.append({
            "date": self.current_date,
            "code": self.code,
            "shares": int(self.shares),
            "avgCost": _round(self.avg_cost),
            "close": _round(close),
            "marketValue": _round(position_value),
            "weight": _round(position_value / equity_value) if equity_value > 0 else 0.0,
            "unrealizedPnl": _round(position_value - self.cost_basis),
            "realizedPnl": _round(self.realized),
            "cash": _round(self.cash),
            "equity": _round(equity_value),
        })
        if self.shares:
            self.exposure_days += 1

    # -- decisions / orders -------------------------------------------------------
    def _next_decision_id(self):
        self._decision_seq += 1
        return "dc_%06d" % self._decision_seq

    def add_decision(self, signal, action, reason="", level="info", detail=None,
                     fill_id=None, decision_date=None):
        if level not in LEVELS:
            raise LedgerError("INVALID_DECISION", "level 需为 %s" % "/".join(LEVELS))
        if len(self.decisions) >= MAX_LEDGER_DECISIONS:
            raise LedgerError("TOO_MANY_EVENTS", "策略决策/日志事件超过上限 %d" % MAX_LEDGER_DECISIONS)
        event = {
            "decisionId": self._next_decision_id(),
            "date": self.current_date,
            "code": self.code,
            "signal": _text(signal, "signal", 60),
            "action": _text(action, "action", 40),
            "reason": _text(reason, "reason", 500),
            "level": level,
        }
        if decision_date and decision_date != self.current_date:
            event["decisionDate"] = decision_date
        if fill_id:
            event["fillId"] = fill_id
        cleaned = _jsonable_detail(detail)
        if cleaned is not None:
            event["detail"] = cleaned
        self.decisions.append(event)
        return event["decisionId"]

    def log(self, message, level="info"):
        return self.add_decision("log", "log", message, level)

    def order_buy(self, shares=None, reason=""):
        quantity = _shares(shares, "买入股数")
        decision_id = self.add_decision(
            "order_buy", "buy", reason or "策略请求买入",
            detail={"requestedShares": quantity} if quantity is not None else {"requestedShares": "all-in"})
        self._queue({"side": "buy", "shares": quantity, "reason": reason or "策略请求买入",
                     "decisionId": decision_id, "signal": "order_buy",
                     "signalDate": self.current_date})
        return decision_id

    def order_sell(self, shares=None, reason=""):
        quantity = _shares(shares, "卖出股数")
        decision_id = self.add_decision(
            "order_sell", "sell", reason or "策略请求卖出",
            detail={"requestedShares": quantity} if quantity is not None else {"requestedShares": "all"})
        self._queue({"side": "sell", "shares": quantity, "reason": reason or "策略请求卖出",
                     "decisionId": decision_id, "signal": "order_sell",
                     "signalDate": self.current_date})
        return decision_id

    def order_all(self, reason=""):
        if self.shares > 0:
            return self.order_sell(shares=None, reason=reason or "全部卖出")
        return self.order_buy(shares=None, reason=reason or "全仓买入")

    def order_target_percent(self, percent, reason=""):
        value = _number(percent, "目标仓位比例")
        if value < 0 or value > 1:
            raise LedgerError("INVALID_ORDER", "目标仓位比例需在 0～1 之间")
        close = self.current_bar.get("close") if self.current_bar else None
        close = _price(close, "当前收盘价")
        target_value = self.equity_value * value
        target_shares = int((target_value / close) // LOT) * LOT
        delta = target_shares - self.shares
        detail = {"targetPercent": value, "targetShares": target_shares,
                  "estimatedPrice": _round(close)}
        if delta > 0:
            return self.order_buy(shares=delta, reason=reason or "调整到目标仓位")
        if delta < 0:
            return self.order_sell(shares=-delta, reason=reason or "调整到目标仓位")
        return self.add_decision("order_target_percent", "hold", reason or "目标仓位无需调整",
                                 detail=detail)

    def _queue(self, order):
        if len(self.pending) >= 100:
            raise LedgerError("TOO_MANY_ORDERS", "单个交易日挂起委托不能超过 100 笔")
        self.pending.append(order)

    # -- execution ----------------------------------------------------------------
    def execute_pending(self, bar):
        """Execute orders queued on the previous close at this bar's open."""
        pending, self.pending = self.pending, []
        open_price = _price(bar["open"], "开盘价")
        for order in pending:
            self._execute_one(order, bar, open_price)

    def _max_affordable(self, fill_price):
        rate = self.commission_rate
        quantity = int(self.cash / (fill_price * (1 + rate)) // LOT) * LOT
        while quantity >= LOT:
            gross = quantity * fill_price
            if gross + self._commission(gross) <= self.cash + 1e-9:
                break
            quantity -= LOT
        return quantity

    def _execute_one(self, order, bar, open_price):
        if order["side"] == "buy":
            self._execute_buy(order, bar, open_price)
        else:
            self._execute_sell(order, bar, open_price)

    def _fill_id(self):
        self._fill_seq += 1
        return "fl_%06d" % self._fill_seq

    def _execute_buy(self, order, bar, open_price):
        fill_price = open_price * (1 + self.slippage_rate)
        requested = order["shares"]
        affordable = self._max_affordable(fill_price)
        wanted = affordable if requested is None else min(requested, affordable)
        quantity = (wanted // LOT) * LOT if requested is not None else wanted
        if requested is not None and quantity < wanted:
            self.add_decision("order_skipped", "buy",
                              "买入股数需为 100 股整数倍，已向下取整；未成交部分不再处理",
                              "warning", detail={"requested": requested, "rounded": quantity})
        if quantity < LOT:
            self.add_decision(
                "order_skipped", "buy",
                "资金不足一手：当时开盘价约 %.2f 元，买 100 股约需 %.0f 元（含费用）"
                % (fill_price, fill_price * LOT),
                "warning", detail={"requested": requested, "availableCash": _round(self.cash)})
            return
        if requested is not None and quantity < requested:
            self.add_decision(
                "order_partial", "buy",
                "资金不足：请求买入 %d 股，按可买数量成交 %d 股" % (requested, quantity),
                "warning", detail={"requested": requested, "filled": quantity})
        gross = quantity * fill_price
        commission = self._commission(gross)
        fee_total = commission
        cash_after = self.cash - gross - commission
        if cash_after < -1e-6:  # defensive: sizing should already guarantee this
            raise LedgerError("ACCOUNTING_ERROR", "买入现金不足（内部对账失败）")
        slippage_amount = (fill_price - open_price) * quantity
        fill = {
            "fillId": self._fill_id(),
            "decisionDate": order.get("signalDate") or self.current_date,
            "date": str(bar["date"]),
            "code": self.code,
            "side": "buy",
            "shares": int(quantity),
            "price": _round(fill_price),
            "grossAmount": _round(gross),
            "commission": _round(commission),
            "stampDuty": 0.0,
            "slippageAmount": _round(slippage_amount),
            "feeTotal": _round(fee_total),
            "netCashFlow": _round(-(gross + fee_total)),
            "cashAfter": _round(cash_after),
            "sharesAfter": int(self.shares + quantity),
            "reason": order["reason"],
            "decisionId": order["decisionId"],
            "timePrecision": "day",
        }
        self.cash = cash_after
        self.shares += quantity
        self.cost_basis += gross + fee_total
        if self.cycle is None:
            self.cycle = {"entryDate": fill["date"], "entryIndex": self.current_index,
                          "entryDecisionId": order["decisionId"], "buyShares": 0,
                          "cost": 0.0, "buyFees": 0.0, "soldGross": 0.0, "soldQty": 0,
                          "sellFees": 0.0, "exitDate": None, "exitIndex": self.current_index,
                          "exitDecisionId": None}
        self.cycle["buyShares"] += quantity
        self.cycle["cost"] += gross + fee_total
        self.cycle["buyFees"] += fee_total
        self.fills.append(fill)
        self.add_decision(
            "fill", "buy",
            "买入成交 %d 股 @ %.4f（含滑点），佣金 %.2f 元" % (quantity, fill_price, commission),
            fill_id=fill["fillId"], decision_date=order.get("signalDate"),
            detail={"grossAmount": fill["grossAmount"], "feeTotal": fill["feeTotal"]})

    def _execute_sell(self, order, bar, open_price):
        requested = order["shares"]
        available = min(self.shares, self.sellable_shares)
        quantity = available if requested is None else min(requested, available)
        if quantity <= 0:
            reason = "没有可卖持仓（当日买入不可当日卖出），未成交" if self.shares else "没有可卖持仓，未成交"
            self.add_decision("order_skipped", "sell", reason, "warning",
                              detail={"requested": requested})
            return
        if requested is not None and quantity < self.shares:
            quantity = (quantity // LOT) * LOT
        if quantity <= 0:
            self.add_decision("order_skipped", "sell",
                              "卖出股数需为 100 股整数倍（部分卖出），未成交", "warning",
                              detail={"requested": requested})
            return
        fill_price = open_price * (1 - self.slippage_rate)
        gross = quantity * fill_price
        commission = self._commission(gross)
        stamp_duty = gross * self.stamp_rate
        fee_total = commission + stamp_duty
        cash_after = self.cash + gross - fee_total
        slippage_amount = (open_price - fill_price) * quantity
        cost_removed = self.cost_basis * quantity / self.shares
        realized_delta = (gross - fee_total) - cost_removed
        fill = {
            "fillId": self._fill_id(),
            "decisionDate": order.get("signalDate") or self.current_date,
            "date": str(bar["date"]),
            "code": self.code,
            "side": "sell",
            "shares": int(quantity),
            "price": _round(fill_price),
            "grossAmount": _round(gross),
            "commission": _round(commission),
            "stampDuty": _round(stamp_duty),
            "slippageAmount": _round(slippage_amount),
            "feeTotal": _round(fee_total),
            "netCashFlow": _round(gross - fee_total),
            "cashAfter": _round(cash_after),
            "sharesAfter": int(self.shares - quantity),
            "reason": order["reason"],
            "decisionId": order["decisionId"],
            "timePrecision": "day",
        }
        self.cash = cash_after
        self.sellable_shares -= quantity
        if quantity == self.shares:
            self.shares = 0
            self.cost_basis = 0.0
        else:
            self.shares -= quantity
            self.cost_basis -= cost_removed
        self.realized += realized_delta
        if self.cycle is not None:
            self.cycle["soldGross"] += gross
            self.cycle["soldQty"] += quantity
            self.cycle["sellFees"] += fee_total
            self.cycle["exitDate"] = fill["date"]
            self.cycle["exitIndex"] = self.current_index
            self.cycle["exitDecisionId"] = order["decisionId"]
        self.fills.append(fill)
        self.add_decision(
            "fill", "sell",
            "卖出成交 %d 股 @ %.4f（含滑点），佣金 %.2f 元、印花税 %.2f 元"
            % (quantity, fill_price, commission, stamp_duty),
            fill_id=fill["fillId"], decision_date=order.get("signalDate"),
            detail={"grossAmount": fill["grossAmount"], "feeTotal": fill["feeTotal"]})
        if self.shares == 0 and self.cycle is not None:
            cycle = self.cycle
            pnl = (cycle["soldGross"] - cycle["sellFees"]) - cycle["cost"]
            self.completed.append({
                "entryDate": cycle["entryDate"],
                "entryPrice": _round(cycle["cost"] / cycle["buyShares"]) if cycle["buyShares"] else 0.0,
                "exitDate": cycle["exitDate"],
                "exitPrice": _round(cycle["soldGross"] / cycle["soldQty"]) if cycle["soldQty"] else 0.0,
                "shares": int(cycle["buyShares"]),
                "holdDays": int(cycle["exitIndex"] - cycle["entryIndex"]),
                "pnl": _round(pnl),
                "returnPct": _round(pnl / cycle["cost"]) if cycle["cost"] else 0.0,
                "fees": _round(cycle["buyFees"] + cycle["sellFees"]),
                "entryDecisionId": cycle["entryDecisionId"],
                "exitDecisionId": cycle["exitDecisionId"],
            })
            self.cycle = None

    # -- finish / publish payload -------------------------------------------------
    def finish(self, last_bar):
        close = _price(last_bar["close"], "收盘价")
        for order in self.pending:
            self.add_decision(
                "order_skipped", order["side"],
                "区间最后一个交易日（%s）生成的委托没有下一交易日可成交，未执行" % self.current_date,
                "warning", detail={"requestedShares": order["shares"]})
        self.pending = []
        final_position_value = self.shares * close
        final_equity = self.cash + final_position_value
        unrealized = final_position_value - self.cost_basis if self.shares else 0.0
        open_cycle_realized = self.realized - sum(item["pnl"] for item in self.completed)
        if not self.shares:
            open_cycle_realized = 0.0
        commission_total = sum(fill["commission"] for fill in self.fills)
        stamp_total = sum(fill["stampDuty"] for fill in self.fills)
        slippage_total = sum(fill["slippageAmount"] for fill in self.fills)
        account = {
            "initialCash": _round(self.capital),
            "finalCash": _round(self.cash),
            "finalPositionValue": _round(final_position_value),
            "finalEquity": _round(final_equity),
            "fees": {
                "commission": _round(commission_total),
                "stampDuty": _round(stamp_total),
                "slippage": _round(slippage_total),
                "total": _round(commission_total + stamp_total + slippage_total),
            },
            "realizedPnl": _round(self.realized),
            "unrealizedPnl": _round(unrealized),
            "openCycleRealizedPnl": _round(open_cycle_realized),
        }
        equity_values = [point["equity"] for point in self.equity]
        returns = [current / previous - 1 for previous, current in zip(equity_values, equity_values[1:])
                   if previous]
        mean = sum(returns) / len(returns) if returns else 0.0
        variance = sum((value - mean) ** 2 for value in returns) / len(returns) if returns else 0.0
        std = math.sqrt(variance)
        final_return = final_equity / self.capital - 1
        annualized = 0.0
        if self.capital > 0 and len(self.equity) > 1:
            ratio = max(final_equity / self.capital, 0.0)
            if ratio > 0:
                annualized = ratio ** (TRADING_DAYS / max(1, len(self.equity) - 1)) - 1
            else:
                annualized = -1.0
        wins = [trade for trade in self.completed if trade["pnl"] > 0]
        max_drawdown = max([0.0] + [-point["drawdown"] for point in self.equity])
        buy_fills = sum(1 for fill in self.fills if fill["side"] == "buy")
        sell_fills = sum(1 for fill in self.fills if fill["side"] == "sell")
        benchmark_return = 0.0
        if self.equity:
            benchmark_return = self.equity[-1]["benchmarkEquity"] / self.capital - 1
        metrics = {
            "startEquity": _round(self.capital),
            "finalEquity": _round(final_equity),
            "totalReturn": _round(final_return),
            "annualizedReturn": _round(annualized),
            "maxDrawdown": _round(max_drawdown),
            "sharpe": _round(mean / std * math.sqrt(TRADING_DAYS)) if std > 0 else 0.0,
            "tradeCount": len(self.completed),
            "winRate": _round(len(wins) / len(self.completed)) if self.completed else 0.0,
            "benchmarkReturn": _round(benchmark_return),
            "exposureDays": self.exposure_days,
            "tradingDays": len(self.equity),
            "fillCount": len(self.fills),
            "buyFills": buy_fills,
            "sellFills": sell_fills,
            "roundTripCount": len(self.completed),
            "feesTotal": account["fees"]["total"],
            "realizedPnl": account["realizedPnl"],
            "unrealizedPnl": account["unrealizedPnl"],
        }
        if self.benchmark:
            first_index = self.first_index_close
            index_return = 0.0
            if first_index:
                index_return = self.index_close[self.current_date] / first_index - 1
            metrics["indexReturn"] = _round(index_return)
            metrics["returnDifferencePct"] = _round((final_return - index_return) * 100)
        symbol_summary = [{
            "code": self.code,
            "buyFills": buy_fills,
            "sellFills": sell_fills,
            "sharesOpen": int(self.shares),
            "realizedPnl": _round(self.realized),
            "unrealizedPnl": _round(unrealized),
            "fees": account["fees"]["total"],
            "totalPnl": _round(self.realized + unrealized),
            "finalMarketValue": _round(final_position_value),
        }]
        limits = list(LIMITS)
        if self.benchmark:
            limits.append(BENCHMARK_LIMIT)
        ledger = {
            "schemaVersion": SCHEMA_VERSION,
            "kind": LEDGER_KIND,
            "availability": {
                "fills": True,
                "positions": True,
                "equity": True,
                "decisions": True,
                "symbolSummary": True,
                "completedTrades": True,
                "benchmark": bool(self.benchmark),
            },
            "input": self.input_info,
            "params": dict(self.params),
            "account": account,
            "equity": self.equity,
            "positions": self.positions,
            "fills": self.fills,
            "symbolSummary": symbol_summary,
            "decisions": self.decisions,
            "completedTrades": self.completed,
            "metrics": metrics,
            "limits": limits,
        }
        reconciliation = reconcile(ledger)
        ledger["reconciliation"] = reconciliation
        ledger["ledgerHash"] = ledger_hash(ledger)
        return ledger


# ---------------------------------------------------------------------------
# Reconciliation: independent recomputation from the raw arrays
# ---------------------------------------------------------------------------

def _jsonable(value):
    if isinstance(value, float):
        return _round(value)
    if isinstance(value, (list, tuple)):
        return [_jsonable(item) for item in value]
    if isinstance(value, dict):
        return {str(key): _jsonable(item) for key, item in value.items()}
    return value


def reconcile(ledger):
    """Recompute the basic ledger invariants independently and report each check."""
    checks = []

    def add(check_id, expected, actual, note=""):
        checks.append({
            "id": check_id,
            "pass": _close(expected, actual),
            "expected": _jsonable(expected),
            "actual": _jsonable(actual),
            "note": note,
        })

    account = ledger.get("account") or {}
    fills = ledger.get("fills") or []
    positions = ledger.get("positions") or []
    equity = ledger.get("equity") or []
    completed = ledger.get("completedTrades") or []
    summary = ledger.get("symbolSummary") or []
    decisions = ledger.get("decisions") or []
    metrics = ledger.get("metrics") or {}
    fees = account.get("fees") or {}
    initial = account.get("initialCash")
    initial = float(initial) if isinstance(initial, (int, float)) else 0.0

    # Fill-level cash and share chains.
    cash = initial
    cash_mismatch = None
    shares = 0
    shares_mismatch = None
    for fill in fills:
        net = fill.get("netCashFlow")
        if isinstance(net, (int, float)):
            cash += float(net)
        if cash_mismatch is None and not _close(cash, fill.get("cashAfter")):
            cash_mismatch = "fill %s cashAfter=%s recomputed=%s" % (
                fill.get("fillId"), fill.get("cashAfter"), _round(cash))
        quantity = fill.get("shares") if isinstance(fill.get("shares"), int) else 0
        shares += quantity if fill.get("side") == "buy" else -quantity
        if shares_mismatch is None and not _close(shares, fill.get("sharesAfter")):
            shares_mismatch = "fill %s sharesAfter=%s recomputed=%s" % (
                fill.get("fillId"), fill.get("sharesAfter"), shares)
    add("fills.cashChain", True, cash_mismatch is None,
        "逐笔净现金流从 initialCash 累加应等于每笔 cashAfter" + ("" if not cash_mismatch else "：" + cash_mismatch))
    add("fills.shareChain", True, shares_mismatch is None,
        "逐笔成交数量累加应等于每笔 sharesAfter" + ("" if not shares_mismatch else "：" + shares_mismatch))
    add("account.finalCash", cash, account.get("finalCash"),
        "逐笔净现金流累加结果应等于 account.finalCash")
    add("account.finalShares", shares,
        positions[-1].get("shares") if positions else (summary[0].get("sharesOpen") if summary else 0),
        "逐笔成交数量累加结果应等于期末持仓")

    # Daily equity identity and the cash/shares reconstruction per day.
    equity_dates = [point.get("date") for point in equity]
    position_dates = [point.get("date") for point in positions]
    add("series.dates", equity_dates, position_dates,
        "positions 与 equity 必须逐日一一对应且顺序一致")
    identity_mismatch = []
    for point in equity:
        if not _close((point.get("cash") or 0) + (point.get("positionValue") or 0),
                      point.get("equity")):
            identity_mismatch.append("equity %s" % point.get("date"))
    add("equity.identity", [], identity_mismatch,
        "每日 cash + positionValue 必须等于 equity")
    cash_by_date = {}
    shares_by_date = {}
    running_cash = initial
    running_shares = 0
    fill_index = 0
    for date in equity_dates:
        while fill_index < len(fills) and str(fills[fill_index].get("date")) <= str(date):
            fill = fills[fill_index]
            running_cash += float(fill.get("netCashFlow") or 0)
            quantity = fill.get("shares") if isinstance(fill.get("shares"), int) else 0
            running_shares += quantity if fill.get("side") == "buy" else -quantity
            fill_index += 1
        cash_by_date[date] = running_cash
        shares_by_date[date] = running_shares
    cash_mismatch = []
    share_mismatch = []
    for point, position in zip(equity, positions):
        date = point.get("date")
        if not _close(cash_by_date.get(date), point.get("cash")):
            cash_mismatch.append("equity %s cash" % date)
        if not _close(cash_by_date.get(date), position.get("cash")):
            cash_mismatch.append("position %s cash" % date)
        if not _close(shares_by_date.get(date), position.get("shares")):
            share_mismatch.append("position %s shares=%s recomputed=%s"
                                  % (date, position.get("shares"), shares_by_date.get(date)))
    add("equity.cash", [], cash_mismatch, "每日现金应等于 initialCash 加此前全部净现金流")
    add("positions.shares", [], share_mismatch, "每日持仓应等于此前全部成交的数量净变化")

    # Fee sums.
    add("fees.commission", sum(float(fill.get("commission") or 0) for fill in fills),
        fees.get("commission"), "account.fees.commission 应等于逐笔佣金之和")
    add("fees.stampDuty", sum(float(fill.get("stampDuty") or 0) for fill in fills),
        fees.get("stampDuty"), "account.fees.stampDuty 应等于逐笔印花税之和")
    add("fees.slippage", sum(float(fill.get("slippageAmount") or 0) for fill in fills),
        fees.get("slippage"), "account.fees.slippage 应等于逐笔滑点金额之和（滑点已含在成交价）")
    add("fees.total", (fees.get("commission") or 0) + (fees.get("stampDuty") or 0)
        + (fees.get("slippage") or 0), fees.get("total"),
        "account.fees.total = commission + stampDuty + slippage")

    # Final equity and the basic PnL identity.
    last_position = positions[-1] if positions else {}
    last_equity_point = equity[-1] if equity else {}
    add("account.finalPositionValue", last_position.get("marketValue"),
        account.get("finalPositionValue"), "期末持仓市值应与最后一个持仓快照一致")
    add("account.finalEquity", (account.get("finalCash") or 0) + (account.get("finalPositionValue") or 0),
        account.get("finalEquity"), "期末权益 = 期末现金 + 期末持仓市值")
    add("equity.last", last_equity_point.get("equity"), account.get("finalEquity"),
        "最后一个交易日权益应等于期末权益")
    add("account.pnlIdentity",
        initial + (account.get("realizedPnl") or 0) + (account.get("unrealizedPnl") or 0),
        account.get("finalEquity"),
        "期末权益 = 初始资金 + 已实现盈亏 + 未实现盈亏（成本含买入费用）")

    # Symbol summary ties back to the account and the position snapshot.
    row = summary[0] if len(summary) == 1 else {}
    add("symbolSummary.rows", 1, len(summary), "单标的账本应有且仅有一行标的汇总")
    add("symbolSummary.sharesOpen", last_position.get("shares", 0), row.get("sharesOpen"),
        "标的汇总期末持仓数量应等于持仓快照")
    add("symbolSummary.finalMarketValue", account.get("finalPositionValue"),
        row.get("finalMarketValue"), "标的汇总期末市值应等于账户期末持仓市值")
    add("symbolSummary.realizedPnl", account.get("realizedPnl"), row.get("realizedPnl"),
        "标的汇总已实现盈亏应等于账户已实现盈亏")
    add("symbolSummary.unrealizedPnl", account.get("unrealizedPnl"), row.get("unrealizedPnl"),
        "标的汇总未实现盈亏应等于账户未实现盈亏")
    add("symbolSummary.totalPnl",
        (row.get("realizedPnl") or 0) + (row.get("unrealizedPnl") or 0), row.get("totalPnl"),
        "标的汇总合计盈亏 = 已实现 + 未实现")
    add("symbolSummary.fees", fees.get("total"), row.get("fees"),
        "标的汇总费用应等于账户费用合计（佣金+印花税+滑点）")
    add("symbolSummary.fillCounts",
        [sum(1 for fill in fills if fill.get("side") == "buy"),
         sum(1 for fill in fills if fill.get("side") == "sell")],
        [row.get("buyFills"), row.get("sellFills")], "标的汇总买卖成交笔数应等于逐笔成交统计")

    # Completed round trips vs realized PnL.
    completed_pnl = sum(float(trade.get("pnl") or 0) for trade in completed)
    add("completedTrades.count", metrics.get("roundTripCount"), len(completed),
        "metrics.roundTripCount 应等于 completedTrades 数量")
    add("completedTrades.pnl",
        completed_pnl + (account.get("openCycleRealizedPnl") or 0),
        account.get("realizedPnl"),
        "已平仓往返盈亏加未平仓部分已实现盈亏应等于账户已实现盈亏")
    if not last_position.get("shares"):
        add("completedTrades.openCycleRealized", 0, account.get("openCycleRealizedPnl"),
            "期末空仓时不应存在未平仓部分的已实现盈亏")

    # Decisions/fills references and identifiers.
    fill_ids = [fill.get("fillId") for fill in fills]
    add("fills.idsUnique", len(set(fill_ids)), len(fill_ids), "fillId 必须唯一")
    dangling = [event.get("fillId") for event in decisions
                if event.get("fillId") and event.get("fillId") not in set(fill_ids)]
    add("decisions.fillLinks", [], dangling, "decisions 中引用的 fillId 必须存在")
    bad_levels = sorted({str(event.get("level")) for event in decisions
                         if event.get("level") not in LEVELS})
    add("decisions.levels", [], bad_levels, "decision level 需为 debug/info/warning/error")
    fill_dates = [str(fill.get("date")) for fill in fills]
    add("fills.dateOrder", sorted(fill_dates), fill_dates, "fills 必须按成交日期非降序")
    bad_fill_dates = [date for date in fill_dates if date not in set(equity_dates)]
    add("fills.dateCovered", [], bad_fill_dates, "每笔成交日期都必须出现在 equity 序列中")

    # Published metrics consistency.
    add("metrics.fillCount", len(fills), metrics.get("fillCount"), "metrics.fillCount 应等于成交笔数")
    add("metrics.finalEquity", account.get("finalEquity"), metrics.get("finalEquity"),
        "metrics.finalEquity 应等于账户期末权益")
    add("metrics.feesTotal", fees.get("total"), metrics.get("feesTotal"),
        "metrics.feesTotal 应等于账户费用合计")
    add("metrics.tradingDays", len(equity), metrics.get("tradingDays"),
        "metrics.tradingDays 应等于 equity 交易日数")
    add("metrics.tradeCount", len(completed), metrics.get("tradeCount"),
        "metrics.tradeCount 应等于已完成往返交易数")

    ok = all(check["pass"] for check in checks)
    return {"ok": bool(ok), "checks": checks}


# ---------------------------------------------------------------------------
# Publish gate: structure + recomputed reconciliation (+ deterministic hash)
# ---------------------------------------------------------------------------

def _is_number(value):
    return (not isinstance(value, bool) and isinstance(value, (int, float))
            and math.isfinite(float(value)))


def validate(ledger):
    """Structural validation plus recomputed reconciliation for publish.

    Returns ``{ok, errors, warnings, reconciliation, ledgerHash}``. ``errors`` are
    stable codes; the job store fails the task instead of publishing a partial ledger.
    """
    errors, warnings = [], []

    def error(code, message):
        errors.append({"code": code, "message": message})

    if not isinstance(ledger, dict):
        return {"ok": False, "errors": [{"code": "LEDGER_INVALID", "message": "账本需为对象"}],
                "warnings": [], "reconciliation": None, "ledgerHash": None}
    if ledger.get("schemaVersion") != SCHEMA_VERSION:
        error("LEDGER_SCHEMA", "账本 schemaVersion 需为 %d" % SCHEMA_VERSION)
    if ledger.get("kind") != LEDGER_KIND:
        error("LEDGER_KIND", "账本 kind 需为 %s" % LEDGER_KIND)
    availability = ledger.get("availability")
    if not isinstance(availability, dict):
        error("LEDGER_AVAILABILITY", "缺少 availability")
    else:
        for key in ("fills", "positions", "equity", "decisions", "symbolSummary"):
            if availability.get(key) is not True:
                error("LEDGER_AVAILABILITY", "availability.%s 必须为 true（零成交也要如实记录）" % key)
    account = ledger.get("account")
    if not isinstance(account, dict):
        error("LEDGER_ACCOUNT", "缺少 account")
    else:
        for key in ("initialCash", "finalCash", "finalPositionValue", "finalEquity",
                    "realizedPnl", "unrealizedPnl"):
            if not _is_number(account.get(key)):
                error("LEDGER_ACCOUNT", "account.%s 必须是有限数字" % key)
        fees = account.get("fees")
        if not isinstance(fees, dict):
            error("LEDGER_ACCOUNT", "缺少 account.fees")
        else:
            for key in ("commission", "stampDuty", "slippage", "total"):
                if not _is_number(fees.get(key)):
                    error("LEDGER_ACCOUNT", "account.fees.%s 必须是有限数字" % key)
    equity = ledger.get("equity")
    positions = ledger.get("positions")
    fills = ledger.get("fills")
    decisions = ledger.get("decisions")
    completed = ledger.get("completedTrades")
    summary = ledger.get("symbolSummary")
    metrics = ledger.get("metrics")
    for name, value, limit in (("equity", equity, MAX_LEDGER_DAYS),
                               ("positions", positions, MAX_LEDGER_DAYS),
                               ("fills", fills, MAX_LEDGER_FILLS),
                               ("decisions", decisions, MAX_LEDGER_DECISIONS)):
        if not isinstance(value, list):
            error("LEDGER_SERIES", "%s 必须是数组" % name)
        elif len(value) > limit:
            error("LEDGER_SERIES", "%s 数量 %d 超过上限 %d" % (name, len(value), limit))
    if isinstance(equity, list) and not equity:
        error("LEDGER_SERIES", "equity 不能为空")
    if isinstance(positions, list) and not positions:
        error("LEDGER_SERIES", "positions 不能为空")
    if not isinstance(completed, list):
        error("LEDGER_SERIES", "completedTrades 必须是数组")
    if not isinstance(summary, list):
        error("LEDGER_SERIES", "symbolSummary 必须是数组")
    if not isinstance(metrics, dict):
        error("LEDGER_METRICS", "缺少 metrics")
    else:
        for key in ("finalEquity", "fillCount", "roundTripCount", "feesTotal", "tradingDays"):
            if key == "fillCount" or key == "roundTripCount" or key == "tradingDays":
                if not isinstance(metrics.get(key), int) or isinstance(metrics.get(key), bool):
                    error("LEDGER_METRICS", "metrics.%s 必须是整数" % key)
            elif not _is_number(metrics.get(key)):
                error("LEDGER_METRICS", "metrics.%s 必须是有限数字" % key)
    if isinstance(fills, list):
        held = sellable = 0
        previous_date = None
        for fill in fills[:MAX_LEDGER_FILLS]:
            if not isinstance(fill, dict):
                error("LEDGER_FILL", "成交记录需为对象")
                break
            missing = [key for key in FILL_KEYS if key not in fill]
            if missing:
                error("LEDGER_FILL", "成交记录缺少字段：%s" % "、".join(missing))
                break
            if fill.get("side") not in SIDES:
                error("LEDGER_FILL", "成交方向必须是 buy/sell")
                break
            if fill.get("timePrecision") != "day":
                error("LEDGER_FILL", "日线账本 timePrecision 必须为 day")
                break
            quantity = fill.get("shares")
            if not isinstance(quantity, int) or isinstance(quantity, bool) or quantity <= 0:
                error("LEDGER_FILL", "成交股数必须为正整数")
                break
            if fill.get("date") != previous_date:
                sellable = held
                previous_date = fill.get("date")
            if fill["side"] == "buy":
                held += quantity
            else:
                if quantity > sellable:
                    error("LEDGER_T_PLUS_ONE", "卖出数量超过前一交易日结转可卖持仓，不能发布 T+0 成交")
                    break
                held -= quantity
                sellable -= quantity
    if isinstance(positions, list):
        dates = [position.get("date") for position in positions if isinstance(position, dict)]
        if len(dates) != len(positions) or any(not DATE_RE.match(str(date)) for date in dates):
            error("LEDGER_POSITION", "持仓快照日期格式不正确")
        elif dates != sorted(dates) or len(set(dates)) != len(dates):
            error("LEDGER_POSITION", "持仓快照日期必须严格递增且不重复")
    if isinstance(equity, list):
        dates = [point.get("date") for point in equity if isinstance(point, dict)]
        if len(dates) != len(equity) or any(not DATE_RE.match(str(date)) for date in dates):
            error("LEDGER_EQUITY", "权益序列日期格式不正确")
        elif dates != sorted(dates) or len(set(dates)) != len(dates):
            error("LEDGER_EQUITY", "权益序列日期必须严格递增且不重复")
    if isinstance(decisions, list):
        bad = [event for event in decisions[:MAX_LEDGER_DECISIONS]
               if isinstance(event, dict) and event.get("level") not in LEVELS]
        if bad:
            error("LEDGER_DECISION", "decision level 需为 debug/info/warning/error")
    limits = ledger.get("limits")
    if not isinstance(limits, list) or not all(isinstance(item, str) for item in limits):
        error("LEDGER_LIMITS", "limits 必须是字符串数组")
    claimed = ledger.get("reconciliation")
    reconciliation = None
    try:
        reconciliation = reconcile(ledger)
    except Exception as exc:  # a malformed ledger must fail closed, never publish
        error("LEDGER_INVALID", "无法对账：%s" % type(exc).__name__)
    if reconciliation is not None and not reconciliation["ok"]:
        failed = [item["id"] for item in reconciliation["checks"] if not item["pass"]]
        error("LEDGER_RECONCILIATION_FAILED", "账本对账未通过：%s" % "、".join(failed[:8]))
    if isinstance(claimed, dict) and claimed.get("ok") is not True:
        error("LEDGER_RECONCILIATION_CLAIM", "账本声称的对账结果不是 ok")
    claimed_hash = ledger.get("ledgerHash")
    computed_hash = ledger_hash(ledger) if isinstance(ledger, dict) else None
    if claimed_hash is not None and claimed_hash != computed_hash:
        error("LEDGER_HASH_MISMATCH", "ledgerHash 与账本内容不一致")
    return {"ok": not errors, "errors": errors, "warnings": warnings,
            "reconciliation": reconciliation, "ledgerHash": computed_hash}
