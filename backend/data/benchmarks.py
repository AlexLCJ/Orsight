"""Optional market-index benchmarks for the single-symbol backtest.

Only 沪深300 is registered. The mapping was checked live against Tencent's
``fqkline/get`` endpoint (``sh000300``, response key ``day``); the index is a price
index, so its return excludes constituent dividends and index-fund fees. The daily
window helper is shared with the stock fetcher in ``backend.backtest.jobs``.
"""

from __future__ import annotations

import datetime as dt

MAX_FETCH_WINDOWS = 12

BENCHMARKS = {
    "csi300": {
        "id": "csi300",
        "name": "沪深300",
        "symbol": "sh000300",
        "source": "腾讯财经（沪深300指数日线）",
        "sourceUrl": "https://gu.qq.com/",
        "adjustment": "价格指数（不复权）",
        "note": "价格指数涨跌，不含成分股分红、指数基金费用或可交易性。",
    },
}


class BenchmarkError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code, self.message = code, message


def options():
    """Browser-facing selectable benchmarks; only registered and data-checked indexes."""
    return [{"id": item["id"], "name": item["name"], "adjustment": item["adjustment"],
             "note": item["note"]} for item in BENCHMARKS.values()]


def get(benchmark_id):
    if not isinstance(benchmark_id, str) or not benchmark_id.strip():
        raise BenchmarkError("INVALID_INPUT", "指数基准编号不正确")
    option = BENCHMARKS.get(benchmark_id.strip())
    if option is None:
        raise BenchmarkError("UNSUPPORTED_BENCHMARK",
                             "暂不支持该指数基准；当前只接通沪深300（csi300）")
    return dict(option)


def _clean_bars(rows):
    out = []
    for row in rows:
        try:
            out.append({"date": str(row["date"]), "close": float(row["close"])})
        except (KeyError, TypeError, ValueError):
            continue
    return out


def snapshot_document(option, bars, retrieved_at, start, end):
    """Frozen index snapshot: close series plus source/range metadata."""
    from backend.backtest import engine

    rows = _clean_bars(bars)
    if not rows:
        raise BenchmarkError("DATA_INSUFFICIENT", "沪深300指数快照为空")
    payload = {"schemaVersion": 1, "type": "index", "id": option["id"],
               "name": option["name"], "symbol": option["symbol"],
               "adjustment": option["adjustment"], "source": option["source"],
               "sourceUrl": option["sourceUrl"], "note": option["note"],
               "requested": {"start": start, "end": end},
               "returned": {"first": rows[0]["date"], "last": rows[-1]["date"]},
               "retrievedAt": retrieved_at, "asOf": rows[-1]["date"],
               "bars": rows, "fields": ["date", "close"]}
    # Content hash covers the index identity and closes, not the fetch timestamp, so
    # the same frozen data keeps the same hash across retries.
    payload["hash"] = engine.digest({"id": option["id"], "symbol": option["symbol"],
                                     "adjustment": option["adjustment"], "bars": rows})
    return payload


def fetch_daily(benchmark_id, start, end, timeout=20):
    """Daily index closes covering ``start``..``end``, paged with the stock helper.

    A source that cannot reach ``start`` fails with the actual earliest date instead of
    silently comparing a shorter period. Individual dates are aligned by the engine;
    missing common trading days also fail there.
    """
    option = get(benchmark_id)
    from backend.backtest import jobs

    warmup = (dt.date.fromisoformat(start) - dt.timedelta(days=400)).isoformat()
    collected = {}
    window_end = end
    for _ in range(MAX_FETCH_WINDOWS):
        rows = jobs._fetch_window(option["symbol"], warmup, window_end, timeout=timeout,
                                  symbol=option["symbol"], qfq=False)
        if not rows:
            break
        window_first = rows[0]["date"]
        added = False
        for row in rows:
            if row["date"] not in collected:
                collected[row["date"]] = row
                added = True
        if not added or len(rows) < jobs.TENCENT_WINDOW_CAP or window_first <= warmup:
            break
        window_end = (dt.date.fromisoformat(window_first) - dt.timedelta(days=1)).isoformat()

    bars = [collected[date] for date in sorted(collected)]
    if not bars:
        raise BenchmarkError("DATA_UNAVAILABLE", "沪深300指数没有可用的日线数据")
    if bars[0]["date"] > start:
        raise BenchmarkError(
            "DATA_INSUFFICIENT",
            "沪深300指数数据不完整：来源最早只能回溯到 %s，请把开始日期改为不早于该日期或缩短区间"
            % bars[0]["date"])
    if not any(start <= bar["date"] <= end for bar in bars):
        raise BenchmarkError("DATA_INSUFFICIENT", "所选区间内没有沪深300指数交易日")
    return _clean_bars(bars)
