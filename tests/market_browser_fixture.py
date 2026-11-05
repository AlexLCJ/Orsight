"""Isolated browser fixture: fake provider, fake answer, no external requests."""

import json
import os
from pathlib import Path
from http.server import ThreadingHTTPServer
from unittest.mock import patch

import sys
import time

from backend import server
from backend.assistant import catalog as agent_catalog
from backend.backtest import jobs as backtest_jobs
from backend.data import neodata as neodata_skill
from backend.research import runs as research_runs


CALLS = []
NEODATA_CALLS = []


class BrowserRunManager(research_runs.RunManager):
    def create(self, provider, model_name, ticker, trade_date, **kwargs):
        if ticker == "STALL":
            with patch.object(research_runs, "RUN_TIMEOUT", 2):
                return super().create(provider, model_name, ticker, trade_date, **kwargs)
        return super().create(provider, model_name, ticker, trade_date, **kwargs)


def mock_answer(provider, model, message, session_id, reasoning_effort="", history=None, on_delta=None):
    CALLS.append({"executor": "default-assistant", "model": model, "prompt": message[:300]})
    if "FAIL_PLEASE" in message:
        raise server.PiResponseError(502, "PROVIDER_UNAVAILABLE", "fixture failure")
    detail = "MOCK_BROWSER_ANSWER: automated test fixture, not real investment research."
    if 'STREAM_MARKDOWN_CHECK' in message or 'STREAM_FAIL_CHECK' in message:
        chunks = ['# 流式标题\n\n**关键结论**正在逐步显示。\n\n',
                  '- 第一条\n- 第二条\n\n> 引用说明\n\n',
                  '```python\nprint("你好")\n```\n\n| 指标 | 值 |\n| --- | --- |\n| PE | 12 |\n\n',
                  '[安全链接](https://example.com) [危险链接](javascript:alert%281%29)\n\n<img src=x onerror=alert(1)>\n\n最后一段。']
        detail = ''.join(chunks)
        if on_delta:
            for index, chunk in enumerate(chunks):
                on_delta(chunk)
                time.sleep(1.2 if index == 0 else .2)
                if 'STREAM_FAIL_CHECK' in message:
                    raise server.PiResponseError(502, 'PROVIDER_UNAVAILABLE', 'fixture interrupted')
    return {"sessionId": session_id, "status": "complete", "type": "report",
            "model": provider["id"] + ":" + model,
            "report": {"summary": "Browser test fixture only",
                       "detail": detail,
                       "sources": [{"title": "Local browser test fixture", "type": "model"}]}}


def mock_neodata(question, token):
    NEODATA_CALLS.append(question)
    return {"code": "200", "suc": True, "data": {
        "apiData": {"entity": [{"name": "600519.SH", "code": "Fixture Moutai"}],
                    "apiRecall": [{"desc": "Fixture quote", "content": "MOCK_NEODATA_QUOTE price=1"}]},
        "docData": {"docRecall": []}}}


FIXTURE_STOCKS = [{"code": "600519", "name": "贵州茅台", "exchange": "上海", "price": 1, "pct": 0,
                   "change": 0, "open": 1, "high": 1.02, "low": 0.98, "prev": 1,
                   "volumeHands": 12345.0, "amount": 1234567.0, "turnover": 0.45, "amplitude": 4.0,
                   "pe": 20.5, "pb": 3.2, "mktcap": 1200000000000.0,
                   "quoteStatus": "交易中", "quoteTime": "2026-11-05 14:56:00"},
                  {"code": "601318", "name": "中国平安", "exchange": "上海", "price": 1, "pct": 0,
                   "change": 0, "open": 1, "high": 1.02, "low": 0.98, "prev": 1,
                   "volumeHands": 23456.0, "amount": 2345678.0, "turnover": 0.45, "amplitude": 4.0,
                   "pe": 20.5, "pb": 3.2, "mktcap": 1200000000000.0,
                   "quoteStatus": "交易中", "quoteTime": "2026-11-05 14:56:00"},
                  {"code": "000001", "name": "平安银行", "exchange": "深圳", "price": 1, "pct": 0,
                   "change": 0, "open": 1, "high": 1.02, "low": 0.98, "prev": 1,
                   "volumeHands": 34567.0, "amount": 3456789.0, "turnover": 0.45, "amplitude": 4.0,
                   "pe": 20.5, "pb": 3.2, "mktcap": 1200000000000.0,
                   "quoteStatus": "交易中", "quoteTime": "2026-11-05 14:56:00"}]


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
        if self.path.startswith("/api/test/market/"):
            return self.test_market()
        return super().do_GET()

    def test_market(self):
        """Deterministic stock-detail datasets for the Playwright gate (harness expectations)."""
        from urllib.parse import parse_qs, urlparse
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        code = str((query.get("code") or ["600519"])[0])
        period = str((query.get("period") or ["day"])[0])
        freq = (query.get("freq") or [None])[0]
        try:
            if parsed.path == "/api/test/market/kline":
                payload = fixture_detail_kline(code, period, freq)
            elif parsed.path == "/api/test/market/intraday":
                payload = fixture_detail_intraday(code)
            elif parsed.path == "/api/test/market/quote":
                payload = fixture_detail_quote(code)
            elif parsed.path == "/api/test/market/meta":
                payload = {"latestDay": DETAIL_TRADE_DAY.isoformat(), "dailyCount": DETAIL_DAILY_COUNT,
                           "minuteFreqs": list(DETAIL_MINUTE_FREQS), "minuteDays": DETAIL_MINUTE_DAYS,
                           "intradayPoints": DETAIL_INTRADAY_POINTS}
            else:
                return self.send_json(404, {"message": "接口不存在"})
        except ValueError as error:
            return self.send_json(400, {"message": str(error)})
        return self.send_json(200, {"ok": True, "result": payload})


def fixture_backtest_bars(code, start, end):
    """Offline daily bars so the browser gate never touches the real quote API."""
    if code == "000000":
        raise backtest_jobs.DataError("DATA_UNAVAILABLE", "fixture: 该代码没有可用日线")
    import datetime as dt
    bars, price, day, index = [], 120.0, dt.date.fromisoformat(start) - dt.timedelta(days=80), 0
    while True:
        if day.weekday() < 5:
            if index < 30:
                price -= 0.6
            elif index < 60:
                price += 1.1
            else:
                price -= 1.3
            bars.append({"date": day.isoformat(), "open": round(price * 0.997, 2), "close": round(price, 2),
                         "high": round(price * 1.01, 2), "low": round(price * 0.99, 2), "volume": 9000.0})
            index += 1
        day += dt.timedelta(days=1)
        if day.isoformat() > end and index > 90:
            break
    return [bar for bar in bars if bar["date"] <= end]


# ---------------------------------------------------------------------------
# Deterministic stock-detail market fixtures (append-only).
#
# tests/check_stock_detail_browser.cjs patches the live cache methods below so
# the stock-detail page exercises the real HTTP routes without touching the
# network. Every bar is a pure function of the stock code, and the same values
# are mirrored on /api/test/market/* so the Node harness can recompute expected
# OHLC / MA / MACD series independently. A fixed trade day keeps runs stable.
# ---------------------------------------------------------------------------
import datetime as dt
import math

DETAIL_TRADE_DAY = dt.date(2026, 11, 5)  # Thursday; fixed on purpose, never "today"
DETAIL_DAILY_COUNT = 160
DETAIL_MINUTE_DAYS = 5
DETAIL_MINUTE_FREQS = (1, 5, 15, 30, 60)
DETAIL_INTRADAY_POINTS = 241
DETAIL_RETRIEVED_AT = "2026-11-05T06:56:00+00:00"
DETAIL_QUOTE_TIME = "2026-11-05 14:56:00"
DETAIL_SOURCE = "Local browser fixture（确定性离线数据）"


def _detail_seed(code):
    return sum(int(ch) for ch in str(code) if ch.isdigit()) % 7


def fixture_detail_stock_name(code):
    for stock in FIXTURE_STOCKS:
        if stock["code"] == code:
            return stock["name"]
    return "Fixture " + str(code)


def fixture_detail_trading_days(count=DETAIL_DAILY_COUNT, end=DETAIL_TRADE_DAY):
    days, day = [], end
    while len(days) < count:
        if day.weekday() < 5:
            days.append(day)
        day -= dt.timedelta(days=1)
    return list(reversed(days))


def fixture_detail_daily_bars(code="600519"):
    """160 weekday bars; close = base + 10*sin(0.15 i) + 0.05 i, OHLC derived from it."""
    base = 100.0 + _detail_seed(code)
    bars, previous = [], base
    for index, day in enumerate(fixture_detail_trading_days()):
        close = round(base + 10.0 * math.sin(index * 0.15) + 0.05 * index, 2)
        open_ = round(previous, 2)
        high = round(max(open_, close) + 0.4 + (index % 3) * 0.1, 2)
        low = round(min(open_, close) - 0.4 - (index % 2) * 0.1, 2)
        volume = float(1000 + (index * 37) % 900)  # 非 7 周期，避免不同窗口巧合相等
        bars.append({"d": day.isoformat(), "label": day.isoformat()[5:], "o": open_, "h": high,
                     "l": low, "c": close, "v": volume})
        previous = close
    return bars


def fixture_detail_aggregate(bars, kind):
    """Aggregate daily bars into ISO-week or calendar-month bars."""
    groups = []
    for bar in bars:
        stamp = dt.date.fromisoformat(bar["d"])
        if kind == "week":
            iso = stamp.isocalendar()
            key = (iso[0], iso[1])
        else:
            key = (stamp.year, stamp.month)
        if not groups or groups[-1][0] != key:
            groups.append((key, []))
        groups[-1][1].append(bar)
    merged = []
    for _key, group in groups:
        last = group[-1]["d"]
        merged.append({"d": last, "label": last[5:], "o": group[0]["o"],
                       "h": max(item["h"] for item in group),
                       "l": min(item["l"] for item in group),
                       "c": group[-1]["c"], "v": float(sum(item["v"] for item in group))})
    return merged


def fixture_detail_minute_ends(freq):
    """A-share session bar end times: 09:30-11:30 and 13:00-15:00."""
    ends = []
    for start, minutes in ((9 * 60 + 30, 120), (13 * 60, 120)):
        for step in range(int(freq), minutes + 1, int(freq)):
            total = start + step
            ends.append("%02d:%02d" % (total // 60, total % 60))
    return ends


def fixture_detail_minute_bars(code="600519", freq=1):
    """5 trading days of minute bars for one frequency (1/5/15/30/60)."""
    freq = int(freq)
    if freq not in DETAIL_MINUTE_FREQS:
        raise ValueError("不支持的分钟频率")
    base = 100.0 + _detail_seed(code)
    days = fixture_detail_trading_days()[-DETAIL_MINUTE_DAYS:]
    ends = fixture_detail_minute_ends(freq)
    bars, previous, index = [], base, 0
    for day in days:
        for minute in ends:
            close = round(base + 9.0 * math.sin(index * 0.02) + 0.02 * index, 2)
            open_ = round(previous, 2)
            high = round(max(open_, close) + 0.04 + (index % 3) * 0.01, 2)
            low = round(min(open_, close) - 0.04 - (index % 2) * 0.01, 2)
            volume = float(200 + (index * 7) % 150)
            stamp = day.isoformat() + " " + minute
            bars.append({"d": stamp, "label": stamp[5:16], "o": open_, "h": high,
                         "l": low, "c": close, "v": volume})
            previous = close
            index += 1
    return bars


def fixture_detail_kline(code="600519", period="day", freq=None, **kwargs):
    """Mirror of server.CACHE.get_kline for day/week/month/minute."""
    period = str(period or "day")
    if period not in ("day", "week", "month", "minute"):
        raise ValueError("不支持的 K 线周期")
    daily = fixture_detail_daily_bars(code)
    if period == "minute":
        try:
            frequency = int(freq if freq is not None else 1)
        except (TypeError, ValueError):
            raise ValueError("分钟频率不正确") from None
        bars = fixture_detail_minute_bars(code, frequency)
        label = "分时成交价" if frequency == 1 else "%d分钟" % frequency
    elif period == "week":
        bars, frequency = fixture_detail_aggregate(daily, "week"), None
        label = "周K"
    elif period == "month":
        bars, frequency = fixture_detail_aggregate(daily, "month"), None
        label = "月K"
    else:
        bars, frequency = daily, None
        label = "日K"
    result = {"code": code, "name": fixture_detail_stock_name(code), "period": period,
              "adjustment": "不复权", "volumeUnit": "手", "frequencyLabel": label,
              "source": DETAIL_SOURCE, "sourceUrl": "http://127.0.0.1/fixture",
              "retrievedAt": DETAIL_RETRIEVED_AT, "prevClose": daily[-2]["c"],
              "bars": bars}
    if frequency is not None:
        result["frequency"] = "%d分钟" % frequency
    return result


def fixture_detail_intraday(code="600519"):
    """241 deterministic intraday points (09:30-11:30, 13:01-15:00) with avg/volume."""
    daily = fixture_detail_daily_bars(code)
    prev_close, target = daily[-2]["c"], daily[-1]["c"]
    labels = ["09:30"] + fixture_detail_minute_ends(1)
    points, volume_sum, amount_sum = [], 0.0, 0.0
    for index, minute in enumerate(labels):
        reverse = len(labels) - 1 - index
        price = round(target + 0.42 * math.sin(reverse * 0.075), 2)
        volume = 0.0 if index == 0 else float(100 + (index * 7) % 90)
        volume_sum += volume
        amount_sum += price * volume
        average = round(target if volume_sum == 0 else amount_sum / volume_sum, 3)
        points.append({"t": minute, "d": DETAIL_TRADE_DAY.isoformat() + " " + minute,
                       "p": price, "avg": average, "v": volume})
    return {"code": code, "name": fixture_detail_stock_name(code), "date": DETAIL_TRADE_DAY.isoformat(),
            "prevClose": prev_close, "source": DETAIL_SOURCE, "retrievedAt": DETAIL_RETRIEVED_AT,
            "adjustment": "实时分时成交价", "volumeUnit": "手", "frequency": "分时",
            "hasAverage": True, "bars": points}


def fixture_detail_quote(code="600519"):
    """Single-stock quote with a fixed five-level order book (deterministic)."""
    seed = _detail_seed(code)
    daily = fixture_detail_daily_bars(code)
    intraday = fixture_detail_intraday(code)["bars"]
    price = intraday[-1]["p"]
    prev_close = daily[-2]["c"]
    high = max(point["p"] for point in intraday)
    low = min(point["p"] for point in intraday)
    change = round(price - prev_close, 2)
    volume_hands = float(sum(point["v"] for point in intraday))
    amount = round(sum(point["p"] * point["v"] * 100 for point in intraday), 2)
    order_book = {
        "time": DETAIL_QUOTE_TIME,
        "bids": [{"price": round(price - 0.01 * (level + 1), 2),
                  "volumeHands": float(120 + seed * 10 + level * 7)} for level in range(5)],
        "asks": [{"price": round(price + 0.01 * (level + 1), 2),
                  "volumeHands": float(110 + seed * 10 + level * 7)} for level in range(5)],
    }
    # “更多口径”12 个确定性字段（与 /api/test/market/quote 镜像一致；无则为 null，不伪造）。
    average = round(amount / (volume_hands * 100), 2) if volume_hands else None
    pe_dynamic = round(20.0 + seed * 1.5, 2)
    return {"code": code, "name": fixture_detail_stock_name(code), "price": price, "change": change,
            "pct": round(change / prev_close * 100, 2), "open": intraday[0]["p"], "high": high, "low": low,
            "prev": prev_close, "volumeHands": volume_hands, "amount": amount,
            "turnover": round(0.45 + seed * 0.07, 2),
            "amplitude": round((high - low) / prev_close * 100, 2),
            "pe": pe_dynamic, "pb": round(3.0 + seed * 0.2, 2),
            "mktcap": float(1200000000000 + seed * 10000000000),
            "average": average,
            "volumeRatio": round(0.8 + seed * 0.07, 2),
            "limitUp": round(prev_close * 1.1, 2),
            "limitDown": round(prev_close * 0.9, 2),
            "totalShares": float(1000000000 + seed * 100000000),
            "floatShares": float(700000000 + seed * 50000000),
            "bps": round(prev_close / 3.2, 2),
            "peDynamic": pe_dynamic,
            "peStatic": round(19.0 + seed * 1.2, 2),
            "peTTM": round(21.0 + seed * 1.1, 2),
            "roe": round(8.0 + seed * 0.8, 2),
            "quoteStatus": "交易中", "quoteTime": DETAIL_QUOTE_TIME,
            "source": DETAIL_SOURCE, "retrievedAt": DETAIL_RETRIEVED_AT,
            "orderBook": order_book, "orderBookNote": None}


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
    server.chat_evidence.collect = lambda *args, **kwargs: ([], [], [])
    server.CACHE.get_snapshot = lambda: {
        "source": "Local browser fixture", "retrievedAt": server.dt.datetime.now(server.BEIJING).isoformat(),
        "stocks": FIXTURE_STOCKS, "indices": [{"name": "上证指数", "pct": 2.16}],
        "summary": {"up": 4667, "down": 779, "flat": 132}, "stale": False,
    }
    # Deterministic stock-detail market data; additive patches only.
    server.CACHE.get_kline = fixture_detail_kline
    server.CACHE.get_intraday = fixture_detail_intraday
    server.CACHE.get_quote = fixture_detail_quote
    server.resolve_stocks = fixture_resolve
    server.RESEARCH_RUNS = BrowserRunManager(
        runs_dir=directory / "runs",
        command=[sys.executable, "-u", str(server.ROOT / "tests" / "fake_research_worker.py")])
    server.agent_runtime_ready = lambda: True
    server.BACKTESTS = backtest_jobs.Store(directory / "backtests", fetcher=fixture_backtest_bars)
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
