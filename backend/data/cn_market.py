"""China-market data adapters for the vendored TradingAgents run (research worker only).

TradingAgents reads prices through yfinance, which is rate-limited/blocked on this
network and thin for A-shares. For Shanghai/Shenzhen symbols this module serves the
same pandas frame from Tencent's public forward-adjusted daily K-line (the source the
workbench market pages already use). Fundamentals and news can additionally come from
the user's NeoData Skill when it is enabled, configured and the run date is recent.
Everything is installed by patching TradingAgents' vendor table in the worker process
only; the vendored source itself is not modified.
"""

from __future__ import annotations

import datetime as dt
import json
import re
from urllib.parse import quote
from urllib.request import Request, urlopen

TENCENT_KLINE = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param="
A_SHARE = re.compile(r"^([0-9]{6})\.(SS|SZ)$", re.I)
SOURCES = []  # Human-readable data provenance, reported back to the workbench.


def a_share(symbol):
    match = A_SHARE.match(str(symbol or "").strip())
    return (("sh" if match.group(2).upper() == "SS" else "sz") + match.group(1)) if match else None


def _fetch(full_code):
    start = (dt.date.today() - dt.timedelta(days=5 * 365)).isoformat()
    url = TENCENT_KLINE + quote("%s,day,%s,%s,2000,qfq" % (full_code, start, dt.date.today().isoformat()), safe=",")
    request = Request(url, headers={"User-Agent": "Mozilla/5.0 TradingAssistant"})
    with urlopen(request, timeout=20) as response:
        data = json.loads(response.read(8 * 1024 * 1024).decode("utf-8"))
    node = (data.get("data") or {}).get(full_code) or {}
    rows = node.get("qfqday") or node.get("day") or []
    quote_row = ((node.get("qt") or {}).get(full_code) or [])
    name = quote_row[1] if len(quote_row) > 1 and isinstance(quote_row[1], str) else ""
    return rows, name


_CACHE = {}


def history_frame(symbol):
    import pandas as pd

    full_code = a_share(symbol)
    if full_code not in _CACHE:
        rows, name = _fetch(full_code)
        records = []
        for item in rows:
            if not isinstance(item, list) or len(item) < 6:
                continue
            try:
                # Tencent order: date, open, close, high, low, volume (lots of 100 shares).
                records.append({"Date": pd.Timestamp(item[0]), "Open": float(item[1]), "High": float(item[3]),
                                "Low": float(item[4]), "Close": float(item[2]), "Volume": float(item[5]) * 100})
            except (TypeError, ValueError):
                continue
        frame = pd.DataFrame.from_records(records)
        if not frame.empty:
            frame = frame.set_index("Date").sort_index()
        _CACHE[full_code] = (frame, name)
        SOURCES.append("腾讯财经日 K 线（前复权，%d 条）· %s" % (len(frame), symbol))
    return _CACHE[full_code]


class _TencentTicker:
    def __init__(self, symbol, real):
        self.symbol, self._real = symbol, real

    def history(self, start=None, end=None, period=None, **kwargs):
        frame, _name = history_frame(self.symbol)
        if frame.empty:
            return frame
        if start is not None:
            frame = frame[frame.index >= str(start)]
        if end is not None:
            frame = frame[frame.index < str(end)]  # yfinance treats end as exclusive
        if period and start is None:
            days = {"5d": 7, "1mo": 31, "3mo": 92, "6mo": 183, "1y": 366, "2y": 731, "5y": 1827}.get(period)
            if days:
                frame = frame[frame.index >= frame.index.max() - dt.timedelta(days=days)]
        return frame.copy()

    def __getattr__(self, name):
        return getattr(self._real.Ticker(self.symbol), name)


class _YahooShim:
    """yfinance, except A-share price history comes from Tencent."""

    def __init__(self, real):
        self._real = real

    def Ticker(self, symbol, *args, **kwargs):  # noqa: N802 - mirrors yfinance's API
        if a_share(symbol):
            return _TencentTicker(symbol, self._real)
        return self._real.Ticker(symbol, *args, **kwargs)

    def __getattr__(self, name):
        return getattr(self._real, name)


def _display(symbol):
    match = A_SHARE.match(symbol)
    return (match.group(1) + (".SH" if match.group(2).upper() == "SS" else ".SZ")) if match else symbol


def _neodata_vendor(neodata, errors, question_for):
    def call(*args, **kwargs):
        question = question_for(*args, **kwargs)
        try:
            result = neodata.query(question)
        except neodata.NeoDataError as exc:
            raise errors.VendorUnavailableError("NeoData: " + exc.code) from None
        SOURCES.append("NeoData 金融数据 · " + question[:60])
        return "# NeoData 金融数据（检索于 %s，北京时间；第三方数据，以来源为准）\n%s" % (
            result["retrievedAt"], result["evidence"])
    return call


def install(trade_date, use_neodata):
    import yfinance

    from tradingagents.agents import context
    from tradingagents.dataflows import errors, router
    from tradingagents.dataflows.vendors.yahoo import market, ohlcv

    shim = _YahooShim(yfinance)
    market.yf = ohlcv.yf = shim
    original_profile = context.get_company_profile

    def profile(symbol):
        if a_share(symbol):
            _frame, name = history_frame(symbol)
            return {"longName": name, "exchange": "SSE" if symbol.upper().endswith(".SS") else "SZSE",
                    "quoteType": "EQUITY"} if name else {}
        return original_profile(symbol)

    context.get_company_profile = profile
    recent = dt.date.fromisoformat(trade_date) >= dt.date.today() - dt.timedelta(days=7)
    if not (use_neodata and recent):
        return []
    from backend.data import neodata

    period = lambda freq: "年度" if str(freq).lower().startswith("annual") else "季度"
    questions = {
        "get_fundamentals": lambda ticker, curr_date=None, **k: "%s 截至%s的公司概况、主营业务、估值（市盈率、市净率、总市值）与最新主要财务指标" % (_display(ticker), curr_date or trade_date),
        "get_balance_sheet": lambda ticker, freq="quarterly", curr_date=None, **k: "%s 最近%s资产负债表主要科目" % (_display(ticker), period(freq)),
        "get_cashflow": lambda ticker, freq="quarterly", curr_date=None, **k: "%s 最近%s现金流量表主要科目" % (_display(ticker), period(freq)),
        "get_income_statement": lambda ticker, freq="quarterly", curr_date=None, **k: "%s 最近%s利润表：营业收入、归母净利润及同比" % (_display(ticker), period(freq)),
        "get_news": lambda ticker, start_date=None, end_date=None, **k: "%s %s至%s的公司新闻与公告" % (_display(ticker), start_date or "", end_date or trade_date),
        "get_global_news": lambda curr_date=None, look_back_days=None, limit=None, **k: "截至%s最近%s天的A股市场与宏观重要财经新闻" % (curr_date or trade_date, look_back_days or 7),
        "get_insider_transactions": lambda ticker, **k: "%s 近期股东增减持与回购" % _display(ticker),
    }
    for method, question in questions.items():
        router.VENDOR_METHODS[method] = {"neodata": _neodata_vendor(neodata, errors, question), **router.VENDOR_METHODS[method]}
    return ["fundamental_data", "news_data"]
