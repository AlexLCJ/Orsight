#!/usr/bin/env python3
"""Local TradingAssistant web server and read-only A-share market adapter.

Run with ``python3 server.py`` and open http://127.0.0.1:8765.
The market endpoints use public Tencent and East Money web requests. They are not an
official data contract, so failures are surfaced instead of replaced by demo
numbers.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import http.client
import json
import math
import os
from pathlib import Path
import re
import signal
import socket
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlparse
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "src"
CACHE_DIR = ROOT / ".cache"
SOURCE = "腾讯财经公开网页行情"
TENCENT_RANK_URL = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList"
TENCENT_KLINE_URL = "https://web.ifzq.gtimg.cn/appstock/app/kline/kline"
TENCENT_MINUTE_URL = "https://ifzq.gtimg.cn/appstock/app/kline/mkline"
TENCENT_INTRADAY_URL = "https://ifzq.gtimg.cn/appstock/app/minute/query"
SINA_KLINE_URL = "https://quotes.sina.cn/cn/api/openapi.php/CN_MarketDataService.getKLineData"
LIST_URL = "https://82.push2.eastmoney.com/api/qt/clist/get"
QUOTE_URL = "https://push2.eastmoney.com/api/qt/stock/get"
HISTORY_URL = "https://push2his.eastmoney.com/api/qt/stock/kline/get"
TRENDS_URL = "https://push2his.eastmoney.com/api/qt/stock/trends2/get"
PAGE_SIZE = 100  # Provider currently caps each response at 100 even if pz is larger.
TENCENT_PAGE_SIZE = 200
QUOTE_TTL = 180
HISTORY_TTL = 300
STOCK_CODE = re.compile(r"^(?:00|30|43|60|68|83|87|92)\d{4}$")
FIELDS = "f2,f3,f4,f5,f6,f7,f8,f9,f10,f12,f13,f14,f15,f16,f17,f18,f20,f21,f23"


class DataUnavailable(Exception):
    pass


def number(value):
    try:
        result = float(value)
        return result if math.isfinite(result) else None
    except (TypeError, ValueError):
        return None


def request_json(url, params, attempts=2):
    address = url + "?" + urlencode(params)
    last_error = None
    for attempt in range(attempts):
        request = Request(address, headers={
            "User-Agent": "Mozilla/5.0",
            "Referer": "https://gu.qq.com/" if "qq.com" in url or "gtimg.cn" in url else "https://quote.eastmoney.com/",
            "Accept": "application/json,text/plain,*/*",
        })
        try:
            with urlopen(request, timeout=12) as response:
                payload = json.load(response)
            if not isinstance(payload, dict):
                raise DataUnavailable("行情接口返回格式异常")
            return payload
        except (HTTPError, URLError, OSError, ValueError, DataUnavailable) as exc:
            last_error = exc
            if attempt + 1 < attempts:
                time.sleep(0.4 * (attempt + 1))
    raise DataUnavailable("行情接口暂不可用：" + str(last_error))


def list_page(page):
    params = {
        "pn": page, "pz": PAGE_SIZE, "po": 1, "np": 1,
        "ut": "bd1d9ddb04089700cf9c27f6f7426281", "fltt": 2,
        "invt": 2, "fid": "f12",
        "fs": "m:0 t:6,m:0 t:80,m:1 t:2,m:1 t:23,m:0 t:81 s:2048",
        "fields": FIELDS,
    }
    data = request_json(LIST_URL, params).get("data")
    if not isinstance(data, dict) or not isinstance(data.get("diff"), list):
        raise DataUnavailable("股票列表第 %d 页为空" % page)
    return int(data.get("total") or 0), data["diff"]


def normalize_stock(row):
    code = str(row.get("f12") or "")
    if not STOCK_CODE.fullmatch(code):
        return None
    exchange = "上海" if code.startswith(("60", "68")) else ("北京" if code.startswith(("43", "83", "87", "92")) else "深圳")
    price = number(row.get("f2"))
    if price is not None and price <= 0:
        price = None
    return {
        "code": code, "name": str(row.get("f14") or code), "exchange": exchange,
        "market": "A", "price": price, "pct": number(row.get("f3")),
        "change": number(row.get("f4")), "volumeHands": number(row.get("f5")),
        "amount": number(row.get("f6")), "amplitude": number(row.get("f7")),
        "turnover": number(row.get("f8")), "pe": number(row.get("f9")),
        "volumeRatio": number(row.get("f10")), "high": number(row.get("f15")),
        "low": number(row.get("f16")), "open": number(row.get("f17")),
        "prev": number(row.get("f18")), "mktcap": number(row.get("f20")),
        "floatMktcap": number(row.get("f21")), "pb": number(row.get("f23")),
        "quoteStatus": "有报价" if price is not None else "无报价",
    }


def fetch_indices():
    items = []
    for secid in ("1.000001", "0.399001", "0.399006"):
        try:
            data = request_json(QUOTE_URL, {
                "secid": secid,
                "fields": "f43,f48,f57,f58,f169,f170",
                "ut": "bd1d9ddb04089700cf9c27f6f7426281",
                "invt": 2, "fltt": 2,
            }, attempts=1).get("data") or {}
            if number(data.get("f43")) is not None:
                items.append({"code": data.get("f57"), "name": data.get("f58"),
                              "value": number(data.get("f43")), "change": number(data.get("f169")),
                              "pct": number(data.get("f170")), "amount": number(data.get("f48"))})
        except DataUnavailable:
            pass
    return items


def fetch_eastmoney_universe():
    reported, first = list_page(1)
    if reported < len(first) or reported <= 0:
        raise DataUnavailable("股票列表总数异常")
    pages = math.ceil(reported / PAGE_SIZE)
    rows = list(first)
    # Request each page once. A partial snapshot must never masquerade as all A shares.
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        futures = {pool.submit(list_page, page): page for page in range(2, pages + 1)}
        page_rows = {}
        for future in concurrent.futures.as_completed(futures):
            page = futures[future]
            total, chunk = future.result()
            if total != reported or not chunk:
                raise DataUnavailable("股票列表分页总数变化或第 %d 页为空" % page)
            page_rows[page] = chunk
    for page in range(2, pages + 1):
        rows.extend(page_rows[page])
    keys = [(str(row.get("f13")), str(row.get("f12"))) for row in rows]
    if len(rows) != reported or len(set(keys)) != reported:
        raise DataUnavailable("股票列表分页不完整：得到 %d / %d 条" % (len(set(keys)), reported))
    stocks = [stock for row in rows if (stock := normalize_stock(row)) is not None]
    if not stocks:
        raise DataUnavailable("没有可识别的 A 股代码")
    priced = [stock for stock in stocks if stock["price"] is not None]
    up = sum(1 for stock in priced if (stock["pct"] or 0) > 0)
    down = sum(1 for stock in priced if (stock["pct"] or 0) < 0)
    flat = len(priced) - up - down
    return {
        "source": "东方财富公开网页行情", "sourceUrl": "https://quote.eastmoney.com/center/gridlist.html#hs_a_board",
        "retrievedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "marketTime": None, "delayKnown": False,
        "reportedEntries": reported, "recognizedStocks": len(stocks),
        "quotedStocks": len(priced), "unquotedStocks": len(stocks) - len(priced),
        "completePages": True, "stocks": stocks, "indices": fetch_indices(),
        "summary": {"up": up, "down": down, "flat": flat,
                    "amount": sum(stock["amount"] or 0 for stock in priced)},
    }


def tencent_list_page(page):
    data = request_json(TENCENT_RANK_URL, {
        "_appver": "11.17.0", "board_code": "aStock", "sort_type": "price",
        "direct": "down", "offset": page * TENCENT_PAGE_SIZE,
        "count": TENCENT_PAGE_SIZE,
    })
    body = data.get("data") or {}
    rows = body.get("rank_list")
    if data.get("code") != 0 or not isinstance(rows, list):
        raise DataUnavailable("腾讯股票列表第 %d 页格式异常" % (page + 1))
    return int(body.get("total") or 0), rows


def normalize_tencent_stock(row):
    full_code = str(row.get("code") or "")
    prefix, code = full_code[:2], full_code[2:]
    if prefix not in ("sh", "sz", "bj") or not STOCK_CODE.fullmatch(code):
        return None
    exchange = {"sh": "上海", "sz": "深圳", "bj": "北京"}[prefix]
    price = number(row.get("zxj"))
    if price is not None and price <= 0:
        price = None
    # Tencent's ranking endpoint reports turnover in 万元, volume in 手,
    # and market capitalisation in 亿元. Keep the API's internal units in 元.
    amount = number(row.get("turnover"))
    cap = number(row.get("zsz"))
    float_cap = number(row.get("ltsz"))
    return {
        "code": code, "name": str(row.get("name") or code), "exchange": exchange,
        "market": "A", "price": price, "pct": number(row.get("zdf")),
        "change": number(row.get("zd")), "volumeHands": number(row.get("volume")),
        "amount": amount * 10000 if amount is not None else None,
        "amplitude": number(row.get("zf")), "turnover": number(row.get("hsl")),
        "pe": number(row.get("pe_ttm")), "volumeRatio": number(row.get("lb")),
        "high": None, "low": None, "open": None, "prev": None,
        "mktcap": cap * 1e8 if cap is not None else None,
        "floatMktcap": float_cap * 1e8 if float_cap is not None else None,
        "pb": None, "quoteStatus": "有报价" if price is not None else "无报价",
    }


def fetch_tencent_indices():
    indices = []
    for full_code in ("sh000001", "sz399001", "sz399006"):
        try:
            data = request_json(TENCENT_KLINE_URL, {"param": full_code + ",day,,,2"}, attempts=1)
            quote = data["data"][full_code]["qt"][full_code]
            if number(quote[3]) is not None:
                indices.append({"code": quote[2], "name": quote[1], "value": number(quote[3]),
                                "change": number(quote[31]), "pct": number(quote[32]), "amount": None})
        except (DataUnavailable, KeyError, IndexError, TypeError):
            pass
    return indices


def fetch_tencent_universe():
    reported, first = tencent_list_page(0)
    if reported <= 0 or not first or len(first) > reported:
        raise DataUnavailable("腾讯股票列表总数异常")
    pages = math.ceil(reported / TENCENT_PAGE_SIZE)
    rows = list(first)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        futures = {pool.submit(tencent_list_page, page): page for page in range(1, pages)}
        chunks = {}
        for future in concurrent.futures.as_completed(futures):
            page = futures[future]
            total, chunk = future.result()
            expected = min(TENCENT_PAGE_SIZE, reported - page * TENCENT_PAGE_SIZE)
            if total != reported or len(chunk) != expected:
                raise DataUnavailable("腾讯股票列表第 %d 页不完整" % (page + 1))
            chunks[page] = chunk
    for page in range(1, pages):
        rows.extend(chunks[page])
    keys = [str(row.get("code")) for row in rows]
    if len(rows) != reported or len(set(keys)) != reported:
        raise DataUnavailable("腾讯股票列表分页不完整：得到 %d / %d 条" % (len(set(keys)), reported))
    stocks = [stock for row in rows if (stock := normalize_tencent_stock(row)) is not None]
    if len(stocks) != reported:
        raise DataUnavailable("腾讯列表包含 %d 条无法识别的 A 股代码" % (reported - len(stocks)))
    priced = [stock for stock in stocks if stock["price"] is not None]
    up = sum(1 for stock in priced if (stock["pct"] or 0) > 0)
    down = sum(1 for stock in priced if (stock["pct"] or 0) < 0)
    return {
        "source": SOURCE, "sourceUrl": "https://gu.qq.com/",
        "retrievedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "marketTime": None, "delayKnown": False,
        "reportedEntries": reported, "recognizedStocks": len(stocks),
        "quotedStocks": len(priced), "unquotedStocks": len(stocks) - len(priced),
        "completePages": True, "stocks": stocks, "indices": fetch_tencent_indices(),
        "summary": {"up": up, "down": down, "flat": len(priced) - up - down,
                    "amount": sum(stock["amount"] or 0 for stock in priced)},
    }


def fetch_universe():
    try:
        return fetch_tencent_universe()
    except DataUnavailable as primary_error:
        try:
            return fetch_eastmoney_universe()
        except DataUnavailable as fallback_error:
            raise DataUnavailable("腾讯、东方财富行情均暂不可用：%s；%s" % (primary_error, fallback_error)) from fallback_error


def fetch_eastmoney_kline(code, period):
    if not STOCK_CODE.fullmatch(code):
        raise ValueError("仅支持六位沪深京 A 股代码")
    if period not in ("day", "week", "month", "minute"):
        raise ValueError("不支持的 K 线周期")
    secid = ("1." if code.startswith("6") else "0.") + code
    if period == "minute":
        data = request_json(TRENDS_URL, {
            "fields1": "f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13",
            "fields2": "f51,f52,f53,f54,f55,f56,f57,f58",
            "ut": "7eea3edcaed734bea9cbfc24409ed989",
            "ndays": 5, "iscr": 0, "secid": secid,
        }).get("data") or {}
        raw = data.get("trends") or []
    else:
        data = request_json(HISTORY_URL, {
            "fields1": "f1,f2,f3,f4,f5,f6",
            "fields2": "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61",
            "ut": "7eea3edcaed734bea9cbfc24409ed989",
            "klt": {"day": 101, "week": 102, "month": 103}[period],
            "fqt": 0, "secid": secid, "beg": "20100101", "end": "20500101",
        }).get("data") or {}
        raw = data.get("klines") or []
    bars = []
    for line in raw:
        parts = line.split(",")
        if len(parts) < 6:
            continue
        values = [number(parts[i]) for i in (1, 3, 4, 2, 5)]
        if any(value is None for value in values):
            continue
        stamp = parts[0]
        bars.append({"d": stamp, "label": stamp[5:16], "o": values[0],
                     "h": values[1], "l": values[2], "c": values[3], "v": values[4]})
    if not bars:
        raise DataUnavailable("该股票暂无 %s K 线数据" % period)
    return {"code": code, "period": period, "adjustment": "不复权",
            "volumeUnit": "手", "source": "东方财富公开网页行情",
            "sourceUrl": "https://quote.eastmoney.com/", "retrievedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
            "bars": bars}


def fetch_tencent_kline(code, period):
    prefix = "sh" if code.startswith(("60", "68")) else ("bj" if code.startswith(("43", "83", "87", "92")) else "sz")
    full_code = prefix + code
    if period == "minute":
        data = request_json(TENCENT_MINUTE_URL, {"param": full_code + ",m1,,320"})
        raw = ((data.get("data") or {}).get(full_code) or {}).get("m1") or []
    else:
        data = request_json(TENCENT_KLINE_URL, {"param": full_code + "," + period + ",,,320"})
        raw = ((data.get("data") or {}).get(full_code) or {}).get(period) or []
    bars = []
    for item in raw:
        if not isinstance(item, list) or len(item) < 6:
            continue
        values = [number(item[i]) for i in (1, 3, 4, 2, 5)]
        if any(value is None for value in values):
            continue
        stamp = str(item[0])
        if period == "minute" and len(stamp) == 12 and stamp.isdigit():
            stamp = stamp[:4] + "-" + stamp[4:6] + "-" + stamp[6:8] + " " + stamp[8:10] + ":" + stamp[10:12]
        bars.append({"d": stamp, "label": stamp[5:16], "o": values[0],
                     "h": values[1], "l": values[2], "c": values[3], "v": values[4]})
    adjustment = "不复权"
    if not bars and period == "minute":
        # Some Beijing securities have no minute OHLC endpoint. Use actual
        # intraday traded prices and label the resulting series accurately.
        data = request_json(TENCENT_INTRADAY_URL, {"code": full_code})
        intraday = ((data.get("data") or {}).get(full_code) or {}).get("data") or {}
        day = str(intraday.get("date") or "")
        if len(day) == 8 and day.isdigit():
            date = day[:4] + "-" + day[4:6] + "-" + day[6:8]
            last_volume = 0.0
            for line in intraday.get("data") or []:
                parts = line.split()
                if len(parts) < 3:
                    continue
                price, cumulative_volume = number(parts[1]), number(parts[2])
                if price is None or cumulative_volume is None or len(parts[0]) != 4:
                    continue
                stamp = date + " " + parts[0][:2] + ":" + parts[0][2:]
                bars.append({"d": stamp, "label": stamp[5:16], "o": price,
                             "h": price, "l": price, "c": price,
                             "v": max(0.0, cumulative_volume - last_volume)})
                last_volume = cumulative_volume
            adjustment = "分时成交价，非分钟 OHLC"
    if not bars:
        raise DataUnavailable("该股票暂无 %s K 线数据" % period)
    return {"code": code, "period": period, "adjustment": adjustment,
            "volumeUnit": "手", "source": SOURCE, "sourceUrl": "https://gu.qq.com/",
            "retrievedAt": dt.datetime.now(dt.timezone.utc).isoformat(), "bars": bars}


def fetch_sina_kline(code, period):
    scale = {"day": 240, "week": 1200, "month": 7200, "minute": 1}[period]
    data = request_json(SINA_KLINE_URL, {
        "symbol": "bj" + code, "scale": scale, "ma": "no", "datalen": 320,
    })
    result = data.get("result") or {}
    raw = result.get("data") or []
    if (result.get("status") or {}).get("code") != 0 or not isinstance(raw, list):
        raise DataUnavailable("新浪北交所 K 线格式异常")
    bars = []
    for item in raw:
        values = [number(item.get(key)) for key in ("open", "high", "low", "close", "volume")]
        if any(value is None for value in values):
            continue
        stamp = str(item.get("day") or "")
        if not stamp:
            continue
        bars.append({"d": stamp[:16], "label": stamp[5:16], "o": values[0],
                     "h": values[1], "l": values[2], "c": values[3],
                     "v": values[4] / 100})  # Sina reports shares; chart uses hands.
    if not bars:
        raise DataUnavailable("新浪暂无该北交所股票 K 线")
    source = "新浪财经公开网页行情"
    if period != "minute":
        # Sina's completed daily/weekly/monthly candles can lag during the
        # session. Tencent supplies the current, still forming candle.
        try:
            current = fetch_tencent_kline(code, period)["bars"][-1]
            if current["d"] > bars[-1]["d"]:
                bars.append(current)
                source += "、腾讯财经公开网页行情"
        except DataUnavailable:
            pass
    return {"code": code, "period": period, "adjustment": "不复权",
            "volumeUnit": "手", "source": source, "sourceUrl": "https://finance.sina.com.cn/",
            "retrievedAt": dt.datetime.now(dt.timezone.utc).isoformat(), "bars": bars}


def fetch_kline(code, period):
    if not STOCK_CODE.fullmatch(code):
        raise ValueError("仅支持六位沪深京 A 股代码")
    if period not in ("day", "week", "month", "minute"):
        raise ValueError("不支持的 K 线周期")
    if code.startswith(("43", "83", "87", "92")):
        try:
            return fetch_sina_kline(code, period)
        except DataUnavailable:
            pass
    try:
        return fetch_tencent_kline(code, period)
    except DataUnavailable as primary_error:
        try:
            return fetch_eastmoney_kline(code, period)
        except DataUnavailable as fallback_error:
            raise DataUnavailable("腾讯、东方财富 K 线均暂不可用：%s；%s" % (primary_error, fallback_error)) from fallback_error


class Cache:
    def __init__(self):
        self.lock = threading.Lock()
        self.snapshot = None
        self.snapshot_at = 0.0
        self.retry_after = 0.0
        self.klines = {}
        self.refreshing = False
        self.condition = threading.Condition(self.lock)
        CACHE_DIR.mkdir(exist_ok=True)
        try:
            self.snapshot = json.loads((CACHE_DIR / "market_snapshot.json").read_text(encoding="utf-8"))
            self.snapshot_at = 0.0  # A disk snapshot is always visibly stale until refreshed.
        except (OSError, ValueError):
            pass

    def get_snapshot(self):
        now = time.monotonic()
        with self.condition:
            if self.snapshot is not None and now - self.snapshot_at < QUOTE_TTL:
                return {**self.snapshot, "stale": False}
            if self.snapshot is not None and now < self.retry_after:
                return {**self.snapshot, "stale": True, "refreshError": "数据源刷新失败，稍后重试"}
            if self.refreshing:
                self.condition.wait_for(lambda: not self.refreshing, timeout=45)
                if self.snapshot is not None:
                    return {**self.snapshot, "stale": time.monotonic() - self.snapshot_at >= QUOTE_TTL}
            self.refreshing = True
        try:
            result = fetch_universe()
            with self.condition:
                self.snapshot = result
                self.snapshot_at = time.monotonic()
                self.retry_after = 0.0
            temp = CACHE_DIR / "market_snapshot.tmp"
            temp.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            os.replace(temp, CACHE_DIR / "market_snapshot.json")
            return {**result, "stale": False}
        except (DataUnavailable, OSError, ValueError) as exc:
            with self.condition:
                self.retry_after = time.monotonic() + 60
                if self.snapshot is None:
                    raise DataUnavailable(str(exc))
                return {**self.snapshot, "stale": True, "refreshError": str(exc)}
        finally:
            with self.condition:
                self.refreshing = False
                self.condition.notify_all()

    def get_kline(self, code, period):
        key = (code, period)
        with self.lock:
            item = self.klines.get(key)
            if item and time.monotonic() - item[0] < HISTORY_TTL:
                return item[1]
        result = fetch_kline(code, period)
        with self.lock:
            self.klines[key] = (time.monotonic(), result)
        return result


CACHE = Cache()
LAB_DEMO = None

# Model API settings live only on this machine (.cache/ is git-ignored). API keys
# are accepted from the page but never sent back; responses carry a masked hint.
AGENT_PROVIDERS = CACHE_DIR / "agent_providers.json"
PROVIDER_TYPES = {"deepseek", "qwen", "kimi", "glm", "custom"}
PROVIDER_ID = re.compile(r"^[\w-]{1,40}$")
MODEL_NAME = re.compile(r"^[\w.\-:/@]{1,100}$")
API_KEY = re.compile(r"^[\x21-\x7e]{1,500}$")
PROVIDER_LOCK = threading.Lock()

# --- POST /api/agent/message：Pi 投研网关 ------------------------------------
# 不再直连上游模型：把解析后的用户请求封装为私密内部 envelope，经仅回环可达的
# 127.0.0.1:8766 转发给 Pi Agent 服务，由 Pi 负责模型调用与报告生成。
# 密钥只在 .cache/agent_providers.json 与本次内存转发中出现，绝不写入其他文件、
# 日志或回传浏览器。
AGENT_SYSTEM_PROMPT = (
    "你是一位专业的A股投研助手。请基于你的知识为用户提供投资研究分析。\n"
    "要求：\n"
    "1. 回答要专业、有条理，用 Markdown 标题与要点组织内容\n"
    "2. 涉及个股分析时，请从基本面、技术面、资金面等角度分析\n"
    "3. 所有投资相关的输出必须附带声明：“以上内容仅供参考，不构成投资建议”\n"
    "4. 红涨绿跌（A股习惯）\n"
    "5. 如果用户的问题不够明确，请先澄清"
)
PI_AGENT_HOST = "127.0.0.1"
PI_AGENT_PORT = 8766
PI_AGENT_PATH = "/agent/message"
PI_TIMEOUT = 180  # Pi 内部链路含模型生成，比行情请求大幅放宽
PI_MAX_RESPONSE = 8 * 1024 * 1024  # 内部响应体积上限，超出视为不可信
AGENT_REPLY_LIMIT = 200_000  # 报告正文最大字符数，超出截断
# 只转发白名单状态码；其余状态一律收敛为 502，避免内部服务异常码直通浏览器。
PI_FORWARD_STATUSES = frozenset({400, 401, 403, 404, 405, 408, 409, 413, 415, 422, 429, 500, 501, 502, 503, 504})
# 尚未保存任何 provider 时的默认预设（DeepSeek）：只缺省地址与模型名，密钥仍必须由
# 用户在设置页填写。以对象标识（is）区分「非用户配置」，用于生成不同的提示文案。
DEEPSEEK_PRESET = {"id": "deepseek", "type": "deepseek", "name": "DeepSeek",
                   "baseUrl": "https://api.deepseek.com", "models": ["deepseek-chat"], "apiKey": ""}


class InvalidInput(ValueError):
    pass


def load_providers():
    try:
        data = json.loads(AGENT_PROVIDERS.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return [item for item in data if isinstance(item, dict) and PROVIDER_ID.fullmatch(str(item.get("id", "")))] \
        if isinstance(data, list) else []


def write_providers(providers):
    AGENT_PROVIDERS.parent.mkdir(exist_ok=True)
    temp = AGENT_PROVIDERS.with_suffix(".tmp")
    temp.write_text(json.dumps(providers, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        os.chmod(temp, 0o600)
    except OSError:
        pass
    os.replace(temp, AGENT_PROVIDERS)


def clean_provider(raw, existing=None):
    if not isinstance(raw, dict):
        raise InvalidInput("缺少提供方配置")
    provider_id = str(raw.get("id") or "")
    name = str(raw.get("name") or "").strip()
    base_url = str(raw.get("baseUrl") or "").strip()
    models = []
    for model in raw.get("models") if isinstance(raw.get("models"), list) else []:
        model = str(model or "").strip()
        if model and model not in models:
            models.append(model)
    if not PROVIDER_ID.fullmatch(provider_id):
        raise InvalidInput("提供方 ID 无效")
    if not name or len(name) > 40:
        raise InvalidInput("显示名称需为 1～40 个字符")
    if not re.fullmatch(r"https?://\S+", base_url) or len(base_url) > 200:
        raise InvalidInput("API 地址需以 http:// 或 https:// 开头")
    if not models or len(models) > 20:
        raise InvalidInput("请填写 1～20 个模型名称")
    if not all(MODEL_NAME.fullmatch(model) for model in models):
        raise InvalidInput("模型名称只能包含字母、数字和 . - _ : / @")
    key = str(raw.get("apiKey") or "").strip()
    if key and not API_KEY.fullmatch(key):
        raise InvalidInput("API 密钥格式不正确")
    if raw.get("clearKey") is True:
        key = ""
    elif not key:
        key = (existing or {}).get("apiKey", "")
    provider_type = str(raw.get("type") or "custom")
    return {"id": provider_id, "type": provider_type if provider_type in PROVIDER_TYPES else "custom",
            "name": name, "baseUrl": base_url, "models": models, "apiKey": key,
            "updatedAt": dt.datetime.now(dt.timezone.utc).isoformat()}


def public_provider(provider):
    key = provider.get("apiKey") or ""
    return {"id": provider["id"], "type": provider.get("type", "custom"), "name": provider.get("name", ""),
            "baseUrl": provider.get("baseUrl", ""), "models": list(provider.get("models") or []),
            "hasKey": bool(key), "keyHint": ("…" + key[-4:]) if len(key) >= 12 else ("已保存" if key else ""),
            "updatedAt": provider.get("updatedAt")}


def save_provider(raw):
    with PROVIDER_LOCK:
        providers = load_providers()
        existing = next((item for item in providers if item["id"] == (raw or {}).get("id")), None)
        provider = clean_provider(raw, existing)
        write_providers([item for item in providers if item["id"] != provider["id"]] + [provider])
    return public_provider(provider)


def delete_provider(provider_id):
    with PROVIDER_LOCK:
        providers = load_providers()
        write_providers([item for item in providers if item["id"] != provider_id])


def list_models():
    models = []
    for provider in load_providers():
        for model in provider.get("models") or []:
            models.append({"id": provider["id"] + ":" + model, "name": model, "providerId": provider["id"],
                           "providerName": provider.get("name", ""), "providerType": provider.get("type", "custom"),
                           "hasKey": bool(provider.get("apiKey")), "status": "untested"})
    return models


class PiNotConnected(Exception):
    """无法连接 Pi 服务（未启动/端口不可达）→ 503 AGENT_NOT_CONNECTED。"""


class PiTimeout(Exception):
    """Pi 服务响应超时 → 504 TIMEOUT。"""


class PiBadResponse(Exception):
    """Pi 服务返回内容不可信（非 JSON/结构异常/非白名单状态码/超长）→ 502 AGENT_BAD_RESPONSE。"""


class PiResponseError(Exception):
    """Pi 服务白名单内的业务错误，按原状态码转发（文案已脱敏）。"""

    def __init__(self, status, code, message):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def redact_secrets(text):
    """服务商错误信息偶会回显（遮罩后的）密钥，透出给前端前统一抹掉。"""
    return re.sub(r"(?:sk|rk)-[A-Za-z0-9_\-]{6,}", "sk-***", str(text))


def agent_error_text(text, secret=""):
    """错误文案脱敏：现有 redact_secrets + 已知密钥精确抹除，归一化并截断。"""
    cleaned = redact_secrets(text)
    if secret:
        cleaned = cleaned.replace(str(secret), "sk-***")
    return " ".join(cleaned.split())[:300]


def strip_secret(text, secret):
    """出站文本防泄漏：把已知密钥精确抹除（不触碰报告正文里的普通词形）。"""
    value = str(text)
    return value.replace(secret, "sk-***") if secret else value


def pi_error_fields(payload):
    """提取 Pi 错误响应中的 (code, message)。

    非 JSON 或字段缺失时返回通用文案，绝不透传原始 body，避免意外回显内部信息。
    """
    if isinstance(payload, dict):
        code = re.sub(r"[^A-Za-z0-9_.\-]", "", str(payload.get("code") or ""))[:60] or "AGENT_ERROR"
        for key in ("message", "error"):
            value = payload.get(key)
            if isinstance(value, str) and value.strip():
                return code, value
        return code, ""
    return "AGENT_ERROR", ""


def resolve_agent_model(requested):
    """把请求中的 model 解析为 (provider, 模型名)。

    requested 兼容 "providerId:模型名"（agent.models.list 的 id）与裸模型名两种写法；
    未指定或匹配不到时用第一个已填密钥的 provider，再退到第一个有模型的 provider，
    都没有则回退内置 DeepSeek 预设（无密钥，由调用方提示去设置页填写）。
    """
    providers = load_providers()
    requested = str(requested or "").strip()
    if requested:
        provider_id, _, model_name = requested.partition(":")
        provider = next((item for item in providers if provider_id and item.get("id") == provider_id), None)
        if provider is not None:
            if model_name:
                return provider, model_name
            models = provider.get("models") or []
            if models:
                return provider, models[0]
        elif provider_id == DEEPSEEK_PRESET["id"]:
            return DEEPSEEK_PRESET, model_name or DEEPSEEK_PRESET["models"][0]
        for item in providers:
            if requested in (item.get("models") or []):
                return item, requested
    for item in providers:
        if item.get("apiKey") and (item.get("models") or []):
            return item, (item.get("models") or [])[0]
    for item in providers:
        if item.get("models") or []:
            return item, (item.get("models") or [])[0]
    return DEEPSEEK_PRESET, DEEPSEEK_PRESET["models"][0]


def post_to_pi(envelope):
    """经 127.0.0.1 把内部 envelope 转发给 Pi 服务，返回 (状态码, JSON 或 None)。

    连接失败 → PiNotConnected；超时 → PiTimeout；HTTP 层异常 → PiBadResponse。
    """
    body = json.dumps(envelope, ensure_ascii=False).encode("utf-8")
    connection = http.client.HTTPConnection(PI_AGENT_HOST, PI_AGENT_PORT, timeout=PI_TIMEOUT)
    try:
        try:
            connection.request("POST", PI_AGENT_PATH, body=body, headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
            })
            response = connection.getresponse()
            raw = response.read(PI_MAX_RESPONSE + 1)
        except (socket.timeout, TimeoutError) as exc:
            raise PiTimeout("Pi 投研服务响应超时") from exc
        except OSError as exc:
            raise PiNotConnected("无法连接 Pi 投研服务（%s）" % type(exc).__name__) from exc
        except http.client.HTTPException as exc:
            raise PiBadResponse("Pi 投研服务返回非法 HTTP 响应") from exc
    finally:
        connection.close()
    if len(raw) > PI_MAX_RESPONSE:
        raise PiBadResponse("Pi 投研服务响应体积异常")
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        payload = None
    return response.status, payload


def validated_agent_report(payload, provider, model_name, fallback_session, secret):
    """校验 Pi 成功响应结构，返回可回传浏览器的净化报告。

    不盲信内部服务：字段类型逐一校验，只复制白名单字段，全部文本再抹除已知密钥；
    结构不合法 → PiBadResponse（对外 502 AGENT_BAD_RESPONSE）。
    """
    if not isinstance(payload, dict) or payload.get("status") != "complete" or payload.get("type") != "report":
        raise PiBadResponse("Pi 服务成功响应缺少 status=complete / type=report 标记")
    report = payload.get("report")
    if not isinstance(report, dict):
        raise PiBadResponse("Pi 服务成功响应缺少 report 对象")
    detail = report.get("detail")
    if not isinstance(detail, str) or not detail.strip():
        raise PiBadResponse("Pi 服务成功响应缺少正文 detail")
    summary = report.get("summary")
    if not isinstance(summary, str) or not summary.strip():
        summary = re.sub(r"^[#>\-*\s]+", "", " ".join(detail.split()))[:100]
    sources = []
    for item in (report.get("sources") if isinstance(report.get("sources"), list) else []):
        if not isinstance(item, dict):
            continue
        title = item.get("title")
        if not isinstance(title, str) or not title.strip():
            continue
        kind = item.get("type")
        entry = {"title": strip_secret(title.strip(), secret)[:200],
                 "type": strip_secret(kind.strip(), secret)[:40] if isinstance(kind, str) and kind.strip() else "model"}
        if isinstance(item.get("url"), str) and item["url"]:
            entry["url"] = strip_secret(item["url"], secret)[:500]
        sources.append(entry)
        if len(sources) >= 50:
            break
    if not sources:
        # 与约定一致地标注回答出处，避免前端落到「等待研究任务返回」的误导态。
        sources = [{"title": "模型回答 · %s（%s）" % (provider.get("name") or provider.get("id"), model_name), "type": "model"}]
    session = payload.get("sessionId")
    if not isinstance(session, str) or not session.strip():
        session = fallback_session
    model_label = payload.get("model")
    if not isinstance(model_label, str) or not model_label.strip():
        model_label = "%s:%s" % (provider.get("id") or "", model_name)
    return {
        "sessionId": strip_secret(session.strip(), secret)[:120],
        "status": "complete",
        "type": "report",
        "report": {
            "summary": strip_secret(summary.strip(), secret)[:500],
            "detail": strip_secret(detail.strip(), secret)[:AGENT_REPLY_LIMIT],
            "sources": sources,
        },
        "model": strip_secret(model_label.strip(), secret)[:160],
    }


def forward_agent_message(provider, model_name, message, session_id, reasoning_effort=""):
    """把用户请求封装为私密内部 envelope，转发到本机 Pi 服务并校验、净化其响应。

    仅本函数接触 apiKey；envelope 只在内存中构造，绝不写日志或落盘。
    """
    secret = str(provider.get("apiKey") or "")
    envelope = {
        "message": message,
        "provider": {
            "id": str(provider.get("id") or ""),
            "name": str(provider.get("name") or provider.get("id") or ""),
            "baseUrl": str(provider.get("baseUrl") or ""),
            "apiKey": secret,
        },
        "model": {"id": model_name},
        "systemPrompt": AGENT_SYSTEM_PROMPT,
    }
    if session_id:
        envelope["sessionId"] = session_id
    if reasoning_effort:
        envelope["reasoningEffort"] = reasoning_effort
    status, payload = post_to_pi(envelope)
    if not 200 <= status < 300:
        if status not in PI_FORWARD_STATUSES:
            raise PiBadResponse("Pi 服务返回非白名单状态码 %d" % status)
        code, raw_message = pi_error_fields(payload)
        message_text = agent_error_text(raw_message, secret) or ("投研智能助手调用失败（HTTP %d）" % status)
        raise PiResponseError(status, code, message_text)
    return validated_agent_report(payload, provider, model_name, session_id, secret)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PUBLIC), **kwargs)

    def handle(self):
        try:
            super().handle()
        except (ConnectionResetError, BrokenPipeError):
            # A readiness probe or browser may disconnect before a response is sent.
            self.close_connection = True

    def log_message(self, format, *args):
        print("%s - %s" % (self.address_string(), format % args))

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path)
        if path.path.startswith('/jupyter/') and LAB_DEMO:
            return LAB_DEMO.proxy(self)
        if path.path == "/api/health":
            return self.send_json(200, {"ok": True, "source": SOURCE,
                                        "service": "tradingassistant-web", "pid": os.getpid()})
        if path.path == "/api/backtest/lab":
            backtest_id = parse_qs(path.query).get("backtestId", [""])[0]
            if not backtest_id:
                return self.send_json(400, {"code": "INVALID_INPUT", "message": "缺少回测 ID"})
            if LAB_DEMO and LAB_DEMO.process.poll() is None:
                descriptor = LAB_DEMO.descriptor(backtest_id)
                if descriptor:
                    return self.send_json(200, descriptor)
                return self.send_json(404, {"code": "NOTEBOOK_NOT_FOUND", "message": "这次回测暂无 Notebook"})
            return self.send_json(501, {
                "code": "JUPYTERLAB_NOT_CONNECTED", "status": "unavailable",
                "backtestId": backtest_id,
                "message": "JupyterLab 服务尚未接入；当前演示回测没有实际执行的 Notebook。"
            })
        if path.path == "/api/agent/providers":
            return self.send_json(200, {"providers": [public_provider(item) for item in load_providers()]})
        if path.path == "/api/agent/models":
            return self.send_json(200, {"models": list_models()})
        if path.path == "/api/market/snapshot":
            try:
                return self.send_json(200, CACHE.get_snapshot())
            except DataUnavailable as exc:
                return self.send_json(503, {"message": str(exc), "source": SOURCE})
        if path.path == "/api/market/kline":
            params = parse_qs(path.query)
            code = params.get("code", [""])[0]
            period = params.get("period", ["day"])[0]
            try:
                return self.send_json(200, CACHE.get_kline(code, period))
            except ValueError as exc:
                return self.send_json(400, {"message": str(exc)})
            except DataUnavailable as exc:
                return self.send_json(503, {"message": str(exc), "source": SOURCE})
        if path.path.startswith("/api/"):
            return self.send_json(404, {"message": "接口不存在"})
        return super().do_GET()

    def same_origin(self):
        origin = self.headers.get("Origin")
        return origin is None or origin == "http://" + self.headers.get("Host", "")

    def read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if not (self.headers.get("Content-Type") or "").startswith("application/json"):
            raise InvalidInput("请求格式需为 JSON")
        if length <= 0 or length > 16384:
            raise InvalidInput("请求内容为空或过大")
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as exc:
            raise InvalidInput("请求内容不是有效 JSON") from exc

    def agent_error(self, status, code, message):
        # /api/agent/message 的错误体按约定带 error 字段；同时补 message，前端 http() 才能直接展示文案。
        return self.send_json(status, {"error": message, "message": message, "code": code})

    def agent_message(self):
        """POST /api/agent/message — Pi 投研网关：转发本机 Pi 服务并回传校验后的报告。"""
        try:
            body = self.read_json()
        except InvalidInput as exc:
            return self.agent_error(400, "INVALID_REQUEST", str(exc))
        payload = body if isinstance(body, dict) else {}
        message = str(payload.get("message") or "").strip()
        if not message:
            return self.agent_error(400, "INVALID_REQUEST", "请输入问题")
        provider, model_name = resolve_agent_model(payload.get("model") or payload.get("modelId"))
        if not provider.get("apiKey"):
            if provider is DEEPSEEK_PRESET:
                return self.agent_error(400, "NO_PROVIDER", "请先在设置页面配置 DeepSeek API 密钥")
            return self.agent_error(400, "NO_PROVIDER",
                                    "请先在设置页面为「%s」填写 API 密钥" % (provider.get("name") or provider.get("id") or "模型服务商"))
        session_id = str(payload.get("sessionId") or payload.get("session_id") or "").strip()
        if not re.fullmatch(r"[\w.\-]{1,120}", session_id):
            # 会话 ID 由本机生成并回传，浏览器后续原样带回；不信任来路不明的长串。
            session_id = "sess-" + os.urandom(8).hex()
        reasoning_effort = str(payload.get("reasoningEffort") or "").strip()
        if not re.fullmatch(r"[\w.\-]{1,20}", reasoning_effort):
            reasoning_effort = ""
        try:
            reply = forward_agent_message(provider, model_name, message, session_id, reasoning_effort)
        except PiNotConnected:
            return self.agent_error(503, "AGENT_NOT_CONNECTED",
                                    "投研智能助手服务未启动或无法连接，请确认已通过 main.py 启动服务后重试")
        except PiTimeout:
            return self.agent_error(504, "TIMEOUT", "投研智能助手响应超时，请稍后重试")
        except PiBadResponse:
            return self.agent_error(502, "AGENT_BAD_RESPONSE", "投研智能助手返回内容异常，请稍后重试")
        except PiResponseError as exc:
            return self.agent_error(exc.status, exc.code, exc.message)
        return self.send_json(200, reply)

    def do_POST(self):
        path = urlparse(self.path).path
        if path.startswith('/jupyter/') and LAB_DEMO:
            return LAB_DEMO.proxy(self)
        if path == "/api/agent/providers" or path.startswith("/api/agent/providers/"):
            # Reject cross-site writes: only pages served by this local server may change settings.
            if not self.same_origin():
                return self.send_json(403, {"code": "FORBIDDEN", "message": "只允许本站页面修改模型配置"})
            try:
                if path == "/api/agent/providers" and self.command == "POST":
                    body = self.read_json()
                    return self.send_json(200, {"provider": save_provider(body.get("provider") if isinstance(body, dict) else None)})
                provider_id = path.rsplit("/", 1)[1]
                if self.command == "DELETE" and PROVIDER_ID.fullmatch(provider_id):
                    delete_provider(provider_id)
                    return self.send_json(200, {"id": provider_id, "status": "deleted"})
            except InvalidInput as exc:
                return self.send_json(400, {"code": "INVALID_INPUT", "message": str(exc)})
            except OSError:
                return self.send_json(500, {"code": "SAVE_FAILED", "message": "模型配置保存失败，请检查 .cache 目录权限"})
        if path == "/api/agent/message" and self.command == "POST":
            # 同模型配置写接口：只允许本站页面触发，避免跨站请求消耗用户的模型额度。
            if not self.same_origin():
                return self.agent_error(403, "FORBIDDEN", "只允许本站页面调用模型服务")
            return self.agent_message()
        return self.send_json(405, {"message": "该接口不支持此请求方式"})

    do_PUT = do_POST
    do_PATCH = do_POST
    do_DELETE = do_POST

    def do_HEAD(self):
        if urlparse(self.path).path.startswith('/jupyter/') and LAB_DEMO:
            return LAB_DEMO.proxy(self)
        return super().do_HEAD()


def interrupt_server(signum, frame):
    raise KeyboardInterrupt


def main():
    global LAB_DEMO, PI_AGENT_PORT
    parser = argparse.ArgumentParser(description="TradingAssistant local market server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--agent-port", type=int, default=8766, help="本机投研智能助手运行端口")
    parser.add_argument('--lab-demo', action='store_true', help='启动原生 JupyterLab 与合成数据演示 Notebook')
    parser.add_argument('--lab-python', help='已安装 jupyterlab 与 ipykernel 的 Python 路径')
    args = parser.parse_args()
    if not 1 <= args.agent_port <= 65535:
        parser.error('--agent-port 必须为 1～65535')
    if args.lab_demo and args.host != '127.0.0.1':
        parser.error('Lab Demo 仅支持 --host 127.0.0.1')
    PI_AGENT_PORT = args.agent_port
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    previous_signals = {}
    try:
        for name in ("SIGTERM", "SIGBREAK"):
            sig = getattr(signal, name, None)
            if sig is not None:
                previous_signals[sig] = signal.signal(sig, interrupt_server)
        if args.lab_demo:
            from lab_demo import LabDemo
            LAB_DEMO = LabDemo(ROOT, server.server_port, args.lab_python)
            print('原生 JupyterLab Demo 已就绪，可从回测列表点击「代码查看」', flush=True)
        print("TradingAssistant: http://%s:%d/" % (args.host, args.port), flush=True)
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        if LAB_DEMO:
            LAB_DEMO.close()
        for sig, handler in previous_signals.items():
            signal.signal(sig, handler)


if __name__ == "__main__":
    main()
